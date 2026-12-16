/**
 * Sliding Window V2: uma consulta inicial reserva ate o limite de vagas.
 * Depois repoe somente as vagas ja liberadas, sem esperar que as demais
 * terminem. O mesmo worker conserva a trava global e
 * os claims serializados, evitando corrida entre SELECT FOR UPDATE.
 */
export type ContinuousWindowResult = {
  claimed: number;
  claimCalls: number;
  peakClaimed: number;
  drained: boolean;
};

export async function runContinuousClaimedItems<T>(input: {
  groupRefills?: boolean;
  maxItems: number;
  maxConcurrentItems: number;
  canClaim?: () => boolean;
  claim: (limit: number) => Promise<T[]>;
  process: (item: T) => Promise<void>;
}): Promise<ContinuousWindowResult> {
  const { maxItems, maxConcurrentItems, claim, process } = input;
  for (const [name, value] of Object.entries({ maxItems, maxConcurrentItems })) {
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new RangeError(name + " precisa ser inteiro positivo.");
    }
  }

  let claimed = 0;
  let claimCalls = 0;
  let peakClaimed = 0;
  let drained = false;
  const active = new Set<Promise<void>>();
  let failure: { cause: unknown } | undefined;

  // Only the coordinator reserves work. Never wait to form a group: if a
  // grouped commit releases multiple slots, refill up to eight in one SELECT.
  // Each reserved item must settle even if a sibling or the next claim fails.
  function start(item: T) {
    const task = Promise.resolve().then(() => process(item))
      .catch(cause => { failure ??= { cause }; })
      .finally(() => { active.delete(task); });
    active.add(task);
  }

  try {
    while (!drained && claimed < maxItems && !failure) {
      if (active.size === maxConcurrentItems) await Promise.race(active);
      if (failure || input.canClaim?.() === false) break;
      const free = maxConcurrentItems - active.size;
      const limit = claimed === 0 ? free : Math.min(free, input.groupRefills ? 8 : 1);
      const count = Math.min(limit, maxItems - claimed);
      const items = await claim(count);
      claimCalls++;
      if (items.length > count) throw new RangeError("Claim retornou mais itens que o limite reservado.");
      claimed += items.length;
      drained = items.length < count;
      for (const item of items) start(item);
      peakClaimed = Math.max(peakClaimed, active.size);
    }
  } catch (cause) {
    failure ??= { cause };
  }
  await Promise.all(active);
  if (failure) throw failure.cause;
  return { claimed, claimCalls, peakClaimed, drained };
}

/**
 * Nao comeca a fila de retentativas enquanto houver itens da primeira
 * passagem em andamento. O limite por ciclo e compartilhado entre fases;
 * os limites de tempo, tentativas e reserva sao mantidos pelo chamador.
 */
export async function runContinuousTwoPassWindow<T>(input: {
  groupRefills?: boolean;
  maxItems: number;
  maxConcurrentItems: number;
  canClaim?: () => boolean;
  claimPrimary: (limit: number) => Promise<T[]>;
  claimRetry: (limit: number) => Promise<T[]>;
  process: (item: T) => Promise<void>;
}): Promise<{
  claimed: number;
  primaryClaimed: number;
  retryClaimed: number;
  claimCalls: number;
  peakClaimed: number;
  primaryDrained: boolean;
}> {
  const primary = await runContinuousClaimedItems({
    groupRefills: input.groupRefills,
    maxItems: input.maxItems,
    maxConcurrentItems: input.maxConcurrentItems,
    canClaim: input.canClaim,
    claim: input.claimPrimary,
    process: input.process
  });

  const remaining = input.maxItems - primary.claimed;
  const retry = primary.drained && remaining > 0 && input.canClaim?.() !== false
    ? await runContinuousClaimedItems({
        maxItems: remaining,
        maxConcurrentItems: input.maxConcurrentItems,
        canClaim: input.canClaim,
        claim: input.claimRetry,
        process: input.process
      })
    : null;

  return {
    claimed: primary.claimed + (retry?.claimed ?? 0),
    primaryClaimed: primary.claimed,
    retryClaimed: retry?.claimed ?? 0,
    claimCalls: primary.claimCalls + (retry?.claimCalls ?? 0),
    peakClaimed: Math.max(primary.peakClaimed, retry?.peakClaimed ?? 0),
    primaryDrained: primary.drained
  };
}
