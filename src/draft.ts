export const DRAFT_SCHEMA_VERSION = 2;

export type DraftStatus =
  | "idle"
  | "empty"
  | "restored"
  | "saved"
  | "conflict"
  | "cleared"
  | "corrupt"
  | "error";

export type DraftTombstoneReason = "submit" | "reset" | "clear";

export interface DraftStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface DraftStorageEvent {
  key?: string | null;
  oldValue?: string | null;
  newValue?: string | null;
}

export interface DraftEventTarget {
  addEventListener(
    type: "storage",
    listener: (event: DraftStorageEvent) => void,
  ): void;
  removeEventListener(
    type: "storage",
    listener: (event: DraftStorageEvent) => void,
  ): void;
}

export interface DraftRecord<Values = Record<string, any>> {
  version: number;
  kind: "draft";
  generation: number;
  instanceId: string;
  savedAt: number;
  values: Values;
  touched: Record<string, boolean>;
}

export interface DraftTombstone {
  version: number;
  kind: "tombstone";
  generation: number;
  instanceId: string;
  deletedAt: number;
  reason: DraftTombstoneReason;
}

export type DraftEnvelope = DraftRecord | DraftTombstone;

export interface DraftSnapshot {
  status: DraftStatus;
  generation: number;
  remoteGeneration?: number;
  conflict: boolean;
  restored: boolean;
  lastSavedAt?: number;
  backupKey?: string;
  reason?: string;
  error?: unknown;
}

export interface DraftLoadResult<Values = Record<string, any>> {
  outcome: "empty" | "draft" | "tombstone" | "corrupt";
  record?: DraftRecord<Values>;
  tombstone?: DraftTombstone;
  backupKey?: string;
  raw?: string | null;
}

export interface DraftWriteResult {
  ok: boolean;
  status: DraftStatus;
  generation: number;
  currentGeneration?: number;
  backupKey?: string;
  reason?: string;
  error?: unknown;
}

export interface DraftCoordinatorOptions<Values = Record<string, any>> {
  key: string;
  storage?: DraftStorage;
  eventTarget?: DraftEventTarget;
  now?: () => number;
  instanceId?: string;
  onSnapshot?: (snapshot: DraftSnapshot) => void;
  onRemoteChange?: (snapshot: DraftSnapshot) => void;
}

export type DraftConfig<Values = Record<string, any>> =
  DraftCoordinatorOptions<Values>;

export interface DraftCoordinator<Values = Record<string, any>> {
  load: () => DraftLoadResult<Values>;
  save: (values: Values, touched?: Record<string, boolean>) => DraftWriteResult;
  clear: (reason?: DraftTombstoneReason) => DraftWriteResult;
  getSnapshot: () => DraftSnapshot;
  subscribe: (listener: (snapshot: DraftSnapshot) => void) => () => void;
  handleStorageEvent: (event: DraftStorageEvent) => void;
  destroy: () => void;
}

export class DraftMigrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DraftMigrationError";
  }
}

const isPlainObject = (value: unknown): value is Record<string, any> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isPositiveInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

const defaultNow = (): number => Date.now();

export const createDraftInstanceId = (): string =>
  `${defaultNow().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export const normalizeDraftTouched = (
  input: unknown,
): Record<string, boolean> => {
  if (!isPlainObject(input)) {
    return {};
  }
  return Object.keys(input).reduce<Record<string, boolean>>((result, key) => {
    const value = input[key];
    result[key] =
      value === true || value === 1 || value === "true"
        ? true
        : value === false || value === 0 || value === "false"
          ? false
          : Boolean(value);
    return result;
  }, {});
};

const normalizeDraftValues = (input: unknown): Record<string, any> => {
  if (!isPlainObject(input)) {
    throw new DraftMigrationError("Draft values must be a plain object");
  }
  return { ...input };
};

const normalizeReason = (value: unknown): DraftTombstoneReason =>
  value === "submit" || value === "reset" || value === "clear"
    ? value
    : "clear";

const normalizeTombstone = (input: Record<string, any>): DraftTombstone => ({
  version: DRAFT_SCHEMA_VERSION,
  kind: "tombstone",
  generation: isPositiveInteger(input.generation) ? input.generation : 1,
  instanceId:
    typeof input.instanceId === "string" && input.instanceId
      ? input.instanceId
      : createDraftInstanceId(),
  deletedAt:
    typeof input.deletedAt === "number" ? input.deletedAt : defaultNow(),
  reason: normalizeReason(input.reason),
});

const normalizeDraftRecord = (
  input: Record<string, any>,
  version: number,
): DraftRecord => ({
  version: DRAFT_SCHEMA_VERSION,
  kind: "draft",
  generation: isPositiveInteger(input.generation) ? input.generation : 1,
  instanceId:
    typeof input.instanceId === "string" && input.instanceId
      ? input.instanceId
      : createDraftInstanceId(),
  savedAt: typeof input.savedAt === "number" ? input.savedAt : defaultNow(),
  values: normalizeDraftValues(input.values),
  touched: normalizeDraftTouched(input.touched),
});

export const migrateDraftPayload = (input: unknown): DraftEnvelope => {
  if (!isPlainObject(input)) {
    throw new DraftMigrationError("Draft payload must be a plain object");
  }

  const version = input.version === undefined ? 0 : Number(input.version);

  if (
    !Number.isInteger(version) ||
    version < 0 ||
    version > DRAFT_SCHEMA_VERSION
  ) {
    throw new DraftMigrationError(
      `Unsupported draft version: ${String(input.version)}`,
    );
  }

  if (version === DRAFT_SCHEMA_VERSION) {
    if (input.kind === "tombstone") {
      return normalizeTombstone(input);
    }
    if (input.kind !== "draft") {
      throw new DraftMigrationError("Draft payload has an unknown kind");
    }
    return normalizeDraftRecord(input, version);
  }

  if (version === 1) {
    return {
      version: DRAFT_SCHEMA_VERSION,
      kind: "draft",
      generation: isPositiveInteger(input.generation) ? input.generation : 1,
      instanceId:
        typeof input.instanceId === "string" && input.instanceId
          ? input.instanceId
          : createDraftInstanceId(),
      savedAt: typeof input.savedAt === "number" ? input.savedAt : defaultNow(),
      values: normalizeDraftValues(input.values),
      touched: normalizeDraftTouched(input.touched),
    };
  }

  const hasStructuredLegacyShape =
    isPlainObject(input.values) &&
    (isPlainObject(input.touched) ||
      isPositiveInteger(input.generation) ||
      typeof input.savedAt === "number");
  const legacyValues = hasStructuredLegacyShape ? input.values : input;

  return {
    version: DRAFT_SCHEMA_VERSION,
    kind: "draft",
    generation: isPositiveInteger(input.generation) ? input.generation : 1,
    instanceId: createDraftInstanceId(),
    savedAt: defaultNow(),
    values: normalizeDraftValues(legacyValues),
    touched: normalizeDraftTouched(input.touched),
  };
};

export const archiveCorruptDraft = (
  storage: DraftStorage,
  key: string,
  raw: string,
  now: () => number = defaultNow,
  instanceId: string = createDraftInstanceId(),
): string => {
  const backupKey = `${key}.corrupt.${now()}.${instanceId}`;
  storage.setItem(backupKey, raw);
  return backupKey;
};

export const getDefaultDraftStorage = (): DraftStorage | undefined => {
  try {
    const candidate = (globalThis as { localStorage?: DraftStorage })
      .localStorage;
    if (
      candidate &&
      typeof candidate.getItem === "function" &&
      typeof candidate.setItem === "function"
    ) {
      return candidate;
    }
  } catch {
    return undefined;
  }
  return undefined;
};

export const getDefaultDraftEventTarget = (): DraftEventTarget | undefined => {
  try {
    const windowCandidate = (globalThis as { window?: DraftEventTarget })
      .window;
    if (
      windowCandidate &&
      typeof windowCandidate.addEventListener === "function" &&
      typeof windowCandidate.removeEventListener === "function"
    ) {
      return windowCandidate;
    }
  } catch {
    return undefined;
  }
  return undefined;
};

export const createDraftCoordinator = <Values = Record<string, any>>(
  options: DraftCoordinatorOptions<Values>,
): DraftCoordinator<Values> => {
  const storage = options.storage ?? getDefaultDraftStorage();
  const eventTarget = options.eventTarget ?? getDefaultDraftEventTarget();
  const now = options.now ?? defaultNow;
  const instanceId = options.instanceId ?? createDraftInstanceId();
  const listeners = new Set<(snapshot: DraftSnapshot) => void>();

  let snapshot: DraftSnapshot = {
    status: "idle",
    generation: 0,
    conflict: false,
    restored: false,
  };

  const emitSnapshot = () => {
    options.onSnapshot?.(snapshot);
    listeners.forEach((listener) => listener(snapshot));
  };

  const updateSnapshot = (patch: Partial<DraftSnapshot>): DraftSnapshot => {
    snapshot = { ...snapshot, ...patch };
    emitSnapshot();
    return snapshot;
  };

  const readCurrentEnvelope = (): DraftEnvelope | undefined => {
    if (!storage) {
      return undefined;
    }
    const raw = storage.getItem(options.key);
    if (raw === null || raw === undefined) {
      return undefined;
    }
    return migrateDraftPayload(JSON.parse(raw));
  };

  const load = (): DraftLoadResult<Values> => {
    if (!storage) {
      updateSnapshot({
        status: "error",
        reason: "draft-storage-unavailable",
      });
      return { outcome: "empty" };
    }

    let raw: string | null;
    try {
      raw = storage.getItem(options.key);
    } catch (error) {
      updateSnapshot({
        status: "error",
        reason: "draft-storage-read-failed",
        error,
      });
      return { outcome: "empty", raw: null };
    }

    if (raw === null || raw === undefined) {
      updateSnapshot({
        status: "empty",
        generation: 0,
        remoteGeneration: undefined,
        conflict: false,
        restored: false,
        lastSavedAt: undefined,
        backupKey: undefined,
        reason: undefined,
        error: undefined,
      });
      return { outcome: "empty", raw };
    }

    try {
      const envelope = migrateDraftPayload(JSON.parse(raw));
      if (envelope.kind === "tombstone") {
        updateSnapshot({
          status: "cleared",
          generation: envelope.generation,
          remoteGeneration: envelope.generation,
          conflict: false,
          restored: false,
          lastSavedAt: envelope.deletedAt,
          backupKey: undefined,
          reason: envelope.reason,
          error: undefined,
        });
        return { outcome: "tombstone", tombstone: envelope, raw };
      }

      updateSnapshot({
        status: "restored",
        generation: envelope.generation,
        remoteGeneration: envelope.generation,
        conflict: false,
        restored: true,
        lastSavedAt: envelope.savedAt,
        backupKey: undefined,
        reason: undefined,
        error: undefined,
      });
      return { outcome: "draft", record: envelope as DraftRecord<Values>, raw };
    } catch (error) {
      let backupKey: string | undefined;
      try {
        backupKey = archiveCorruptDraft(storage, options.key, raw, now);
      } catch (archiveError) {
        updateSnapshot({
          status: "error",
          reason: "draft-corrupt-archive-failed",
          error: archiveError,
        });
        return { outcome: "corrupt", raw };
      }

      updateSnapshot({
        status: "corrupt",
        generation: 0,
        remoteGeneration: undefined,
        conflict: false,
        restored: false,
        backupKey,
        reason: "unreadable-draft",
        error,
      });
      return { outcome: "corrupt", backupKey, raw };
    }
  };

  const save = (
    values: Values,
    touched: Record<string, boolean> = {},
  ): DraftWriteResult => {
    if (!storage) {
      const result: DraftWriteResult = {
        ok: false,
        status: "error",
        generation: snapshot.generation,
        reason: "draft-storage-unavailable",
      };
      updateSnapshot({ status: "error", reason: result.reason });
      return result;
    }

    let currentGeneration = 0;
    try {
      const currentEnvelope = readCurrentEnvelope();
      if (currentEnvelope) {
        currentGeneration = currentEnvelope.generation;
      }
    } catch (error) {
      if (snapshot.status !== "corrupt" || !snapshot.backupKey) {
        updateSnapshot({
          status: "error",
          reason: "draft-storage-read-failed",
          error,
        });
        return {
          ok: false,
          status: "error",
          generation: snapshot.generation,
          reason: "draft-storage-read-failed",
          error,
        };
      }
    }

    if (currentGeneration !== snapshot.generation) {
      updateSnapshot({
        status: "conflict",
        conflict: true,
        remoteGeneration: currentGeneration,
        reason: "generation-mismatch",
      });
      return {
        ok: false,
        status: "conflict",
        generation: snapshot.generation,
        currentGeneration,
        reason: "generation-conflict",
      };
    }

    const nextGeneration = snapshot.generation + 1;
    const savedAt = now();
    const record: DraftRecord<Values> = {
      version: DRAFT_SCHEMA_VERSION,
      kind: "draft",
      generation: nextGeneration,
      instanceId,
      savedAt,
      values,
      touched: normalizeDraftTouched(touched),
    };

    try {
      storage.setItem(options.key, JSON.stringify(record));
    } catch (error) {
      updateSnapshot({
        status: "error",
        reason: "draft-storage-write-failed",
        error,
      });
      return {
        ok: false,
        status: "error",
        generation: snapshot.generation,
        reason: "draft-storage-write-failed",
        error,
      };
    }

    updateSnapshot({
      status: "saved",
      generation: nextGeneration,
      remoteGeneration: nextGeneration,
      conflict: false,
      restored: false,
      lastSavedAt: savedAt,
      backupKey: undefined,
      reason: undefined,
      error: undefined,
    });

    return {
      ok: true,
      status: "saved",
      generation: nextGeneration,
      currentGeneration: nextGeneration,
    };
  };

  const clear = (reason: DraftTombstoneReason = "clear"): DraftWriteResult => {
    if (!storage) {
      const result: DraftWriteResult = {
        ok: false,
        status: "error",
        generation: snapshot.generation,
        reason: "draft-storage-unavailable",
      };
      updateSnapshot({ status: "error", reason: result.reason });
      return result;
    }

    let currentGeneration = snapshot.generation;
    try {
      const currentEnvelope = readCurrentEnvelope();
      if (currentEnvelope) {
        currentGeneration = currentEnvelope.generation;
      }
    } catch (error) {
      if (snapshot.status !== "corrupt" || !snapshot.backupKey) {
        updateSnapshot({
          status: "error",
          reason: "draft-storage-read-failed",
          error,
        });
        return {
          ok: false,
          status: "error",
          generation: snapshot.generation,
          reason: "draft-storage-read-failed",
          error,
        };
      }
    }

    const nextGeneration = Math.max(snapshot.generation, currentGeneration) + 1;
    const deletedAt = now();
    const tombstone: DraftTombstone = {
      version: DRAFT_SCHEMA_VERSION,
      kind: "tombstone",
      generation: nextGeneration,
      instanceId,
      deletedAt,
      reason,
    };

    try {
      storage.setItem(options.key, JSON.stringify(tombstone));
    } catch (error) {
      updateSnapshot({
        status: "error",
        reason: "draft-tombstone-write-failed",
        error,
      });
      return {
        ok: false,
        status: "error",
        generation: snapshot.generation,
        reason: "draft-tombstone-write-failed",
        error,
      };
    }

    updateSnapshot({
      status: "cleared",
      generation: nextGeneration,
      remoteGeneration: nextGeneration,
      conflict: false,
      restored: false,
      lastSavedAt: deletedAt,
      backupKey: undefined,
      reason,
      error: undefined,
    });

    return {
      ok: true,
      status: "cleared",
      generation: nextGeneration,
      currentGeneration: nextGeneration,
    };
  };

  const handleStorageEvent = (event: DraftStorageEvent): void => {
    if (!event || event.key !== options.key || event.newValue == null) {
      if (event && event.key === options.key && event.newValue == null) {
        updateSnapshot({
          status: "cleared",
          conflict: true,
          reason: "remote-storage-cleared",
        });
        options.onRemoteChange?.(snapshot);
      }
      return;
    }

    try {
      const envelope = migrateDraftPayload(JSON.parse(event.newValue));
      if (envelope.instanceId === instanceId) {
        return;
      }
      if (envelope.generation <= snapshot.generation) {
        return;
      }

      if (envelope.kind === "tombstone") {
        updateSnapshot({
          status: "cleared",
          conflict: true,
          remoteGeneration: envelope.generation,
          reason: "remote-tombstone",
        });
      } else {
        updateSnapshot({
          status: "conflict",
          conflict: true,
          remoteGeneration: envelope.generation,
          reason: "remote-generation",
        });
      }
      options.onRemoteChange?.(snapshot);
    } catch {
      return;
    }
  };

  if (eventTarget) {
    eventTarget.addEventListener("storage", handleStorageEvent);
  }

  return {
    load,
    save,
    clear,
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    handleStorageEvent,
    destroy: () => {
      eventTarget?.removeEventListener("storage", handleStorageEvent);
      listeners.clear();
    },
  };
};
