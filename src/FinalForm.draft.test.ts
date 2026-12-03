import createForm from "./FinalForm";
import { migrateDraftPayload } from "./draft";
import type {
  DraftStorage,
  DraftStorageEvent,
  DraftEventTarget,
} from "./draft";

class MemoryStorage implements DraftStorage {
  private readonly store = new Map<string, string>();

  getItem(key: string): string | null {
    return this.store.has(key) ? (this.store.get(key) as string) : null;
  }

  setItem(key: string, value: string): void {
    this.store.set(key, String(value));
  }

  removeItem(key: string): void {
    this.store.delete(key);
  }

  entries(): Array<[string, string]> {
    return Array.from(this.store.entries());
  }
}

class MemoryStorageEventTarget implements DraftEventTarget {
  private readonly listeners = new Set<(event: DraftStorageEvent) => void>();

  addEventListener(
    _type: "storage",
    listener: (event: DraftStorageEvent) => void,
  ): void {
    this.listeners.add(listener);
  }

  removeEventListener(
    _type: "storage",
    listener: (event: DraftStorageEvent) => void,
  ): void {
    this.listeners.delete(listener);
  }

  emit(event: DraftStorageEvent): void {
    this.listeners.forEach((listener) => listener(event));
  }
}

describe("FinalForm.draft", () => {
  it("migrates an unversioned legacy draft and restores values and touched defaults", () => {
    const storage = new MemoryStorage();
    const key = "registration-draft";
    const legacyDraft = {
      applicantName: "林晓",
      phone: "13800001234",
      city: "上海",
    };
    storage.setItem(key, JSON.stringify(legacyDraft));

    const form = createForm<{
      applicantName?: string;
      phone?: string;
      city?: string;
      email?: string;
    }>({
      onSubmit: jest.fn(),
      initialValues: {
        applicantName: "",
        phone: "",
        city: "北京",
        email: "",
      },
      draft: {
        key,
        storage,
        now: () => 1000,
      },
    });

    const applicantName = jest.fn();
    const phone = jest.fn();
    form.registerField("applicantName", applicantName, {
      value: true,
      touched: true,
    });
    form.registerField("phone", phone, { value: true, touched: true });

    expect(form.getState().values).toEqual({
      applicantName: "林晓",
      phone: "13800001234",
      city: "上海",
      email: "",
    });
    expect(applicantName.mock.calls[0][0].value).toBe("林晓");
    expect(phone.mock.calls[0][0].value).toBe("13800001234");
    expect(applicantName.mock.calls[0][0].touched).toBe(false);
    expect(form.getState().touched?.applicantName).toBe(false);
    expect(form.getState().draftStatus).toBe("restored");
    expect(form.getState().draftGeneration).toBe(1);

    const migrated = migrateDraftPayload(
      JSON.parse(storage.getItem(key) as string),
    );
    expect(migrated).toEqual({
      version: 2,
      kind: "draft",
      generation: 1,
      instanceId: expect.any(String),
      savedAt: expect.any(Number),
      values: legacyDraft,
      touched: {},
    });

    form.blur("applicantName");

    const nextDraft = JSON.parse(storage.getItem(key) as string);
    expect(form.getState().touched?.applicantName).toBe(true);
    expect(nextDraft).toMatchObject({
      version: 2,
      kind: "draft",
      generation: 2,
      values: { ...legacyDraft, applicantName: "林晓" },
      touched: { applicantName: true },
    });
  });

  it("coordinates two tab instances by generation and rejects stale writes", async () => {
    const storage = new MemoryStorage();
    const events = new MemoryStorageEventTarget();
    const key = "registration-tab-draft";
    const submitTabA = jest.fn(() => undefined);
    const onRemoteChangeB = jest.fn();

    const formA = createForm<{ name: string }>({
      onSubmit: submitTabA,
      initialValues: { name: "" },
      draft: {
        key,
        storage,
        eventTarget: events,
        instanceId: "tab-a",
        now: () => 1000,
      },
    });
    const formB = createForm<{ name: string }>({
      onSubmit: jest.fn(),
      initialValues: { name: "" },
      draft: {
        key,
        storage,
        eventTarget: events,
        instanceId: "tab-b",
        now: () => 2000,
        onRemoteChange: onRemoteChangeB,
      },
    });

    formA.registerField("name", jest.fn(), { value: true });
    formB.registerField("name", jest.fn(), { value: true });

    formA.change("name", "Alice");
    const firstWrite = storage.getItem(key) as string;

    expect(formA.getState().draftStatus).toBe("saved");
    expect(formA.getState().draftGeneration).toBe(1);
    expect(JSON.parse(firstWrite)).toMatchObject({
      kind: "draft",
      generation: 1,
      instanceId: "tab-a",
      values: { name: "Alice" },
    });

    events.emit({ key, newValue: firstWrite, oldValue: null });
    expect(formB.getState().draftStatus).toBe("conflict");
    expect(formB.getState().draftConflict).toBe(true);
    expect(formB.getState().draftRemoteGeneration).toBe(1);
    expect(onRemoteChangeB).toHaveBeenCalledTimes(1);

    formB.change("name", "Bob");
    expect(formB.getState().values.name).toBe("Bob");
    expect(formB.getState().draftStatus).toBe("conflict");
    expect(formB.getState().draftConflict).toBe(true);
    expect(formB.getState().draftGeneration).toBe(0);
    expect(formB.getState().draftRemoteGeneration).toBe(1);
    expect(storage.getItem(key)).toBe(firstWrite);
    expect(JSON.parse(storage.getItem(key) as string)).toMatchObject({
      kind: "draft",
      generation: 1,
      values: { name: "Alice" },
    });

    await formA.submit();
    expect(submitTabA).toHaveBeenCalledTimes(1);

    const submitTombstone = storage.getItem(key) as string;
    expect(JSON.parse(submitTombstone)).toMatchObject({
      kind: "tombstone",
      reason: "submit",
      generation: 2,
      instanceId: "tab-a",
    });
    expect(formA.getState().draftStatus).toBe("cleared");
    expect(formA.getState().draftGeneration).toBe(2);

    events.emit({ key, newValue: submitTombstone, oldValue: firstWrite });
    expect(formB.getState().draftStatus).toBe("cleared");
    expect(formB.getState().draftConflict).toBe(true);
    expect(onRemoteChangeB).toHaveBeenCalledTimes(2);

    formB.change("name", "Bobby");
    expect(formB.getState().draftStatus).toBe("conflict");
    expect(formB.getState().draftRemoteGeneration).toBe(2);
    expect(JSON.parse(storage.getItem(key) as string)).toMatchObject({
      kind: "tombstone",
      generation: 2,
    });

    formB.reset();
    const resetTombstone = storage.getItem(key) as string;
    expect(JSON.parse(resetTombstone)).toMatchObject({
      kind: "tombstone",
      reason: "reset",
      generation: 3,
      instanceId: "tab-b",
    });
    expect(formB.getState().values.name).toBe("");
    expect(formB.getState().draftStatus).toBe("cleared");

    events.emit({ key, newValue: resetTombstone, oldValue: submitTombstone });
    expect(formA.getState().draftStatus).toBe("cleared");
    expect(formA.getState().draftConflict).toBe(true);

    formA.change("name", "Alice two");
    expect(formA.getState().values.name).toBe("Alice two");
    expect(formA.getState().draftStatus).toBe("conflict");
    expect(formA.getState().draftRemoteGeneration).toBe(3);
    expect(JSON.parse(storage.getItem(key) as string)).toMatchObject({
      kind: "tombstone",
      reason: "reset",
      generation: 3,
    });
  });

  it("archives unreadable draft data before falling back to default values", () => {
    const storage = new MemoryStorage();
    const key = "registration-corrupt-draft";
    const corruptRaw = "{this is not valid json";
    storage.setItem(key, corruptRaw);

    const form = createForm<{ name: string }>({
      onSubmit: jest.fn(),
      initialValues: { name: "default" },
      draft: {
        key,
        storage,
        now: () => 1234,
      },
    });

    expect(form.getState().values).toEqual({ name: "default" });
    expect(form.getState().draftStatus).toBe("corrupt");

    const backups = storage
      .entries()
      .filter(
        ([backupKey, value]) =>
          backupKey.startsWith(`${key}.corrupt.`) && value === corruptRaw,
      );
    expect(backups).toHaveLength(1);
    expect(backups[0][0]).toContain(`${key}.corrupt.1234.`);
    expect(storage.getItem(key)).toBe(corruptRaw);

    form.registerField("name", jest.fn(), { value: true });
    form.change("name", "recovered");

    expect(form.getState().draftStatus).toBe("saved");
    expect(form.getState().draftGeneration).toBe(1);
    expect(JSON.parse(storage.getItem(key) as string)).toMatchObject({
      version: 2,
      kind: "draft",
      generation: 1,
      values: { name: "recovered" },
    });
    expect(
      storage
        .entries()
        .filter(([backupKey]) => backupKey.startsWith(`${key}.corrupt.`)),
    ).toHaveLength(1);
  });
});
