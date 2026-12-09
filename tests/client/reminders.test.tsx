// @vitest-environment jsdom
/**
 * The reminders section in Settings: the Frequent reminders switch saves
 * optimistically, and the league and friends switches say what they depend on.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { App } from "../../src/App.js";
import { ApiError } from "../../src/lib/api-client.js";
import { createSettingsStore } from "../../src/lib/settings.js";
import { createFakeApi } from "../helpers/fake-api.js";

beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState(null, "", "/settings");
});

type Api = ReturnType<typeof createFakeApi>["api"];

const renderSettings = async (supported: boolean, dense = false) => {
  const { api } = createFakeApi();
  const base = await api.fetchNotifications();
  const view = {
    ...base,
    available: true,
    publicKey: "key",
    dense: supported,
    settings: { ...base.settings, dense },
  };
  api.fetchNotifications.mockResolvedValue(view);
  render(<App api={api} settings={createSettingsStore(null)} />);
  return { api, view };
};

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

describe("the frequent reminders switch", () => {
  it("turns on at once, saves { dense: true }, and dims the league and friends switches while off", async () => {
    const { api, view } = await renderSettings(true);
    const pending = deferred<Awaited<ReturnType<Api["saveNotifications"]>>>();
    api.saveNotifications.mockReturnValue(pending.promise);

    const dense = (await screen.findByRole("checkbox", {
      name: /^(nhắc học dày đặc|frequent reminders)/i,
    })) as HTMLInputElement;
    expect(dense.checked).toBe(false);
    const note =
      /chỉ dùng khi bật nhắc học dày đặc|only used with frequent reminders on/i;
    for (const name of [/^(giải đấu|league)/i, /^(bạn bè|friends)/i]) {
      const box = screen.getByRole("checkbox", { name });
      const described = box.getAttribute("aria-describedby");
      expect(described).toBeTruthy();
      expect(document.getElementById(described!)?.textContent).toMatch(note);
    }

    fireEvent.click(dense);
    expect(api.saveNotifications).toHaveBeenCalledWith({ dense: true });
    // Checked before the request has finished.
    expect(dense.checked).toBe(true);
    pending.resolve({ ...view, settings: { ...view.settings, dense: true } });
    await waitFor(() => expect(dense.checked).toBe(true));
    // The server's answer was adopted: the "only used with" notes are gone.
    await waitFor(() => expect(screen.queryByText(/chỉ dùng khi bật nhắc học dày đặc|only used with frequent reminders on/i)).toBeNull());
  });

  it('ignores a second click while the first save is on the way', async () => {
    const { api, view } = await renderSettings(true);
    const pending = deferred<Awaited<ReturnType<Api['saveNotifications']>>>();
    api.saveNotifications.mockReturnValue(pending.promise);
    const dense = (await screen.findByRole('checkbox', { name: /^(nhắc học dày đặc|frequent reminders)/i })) as HTMLInputElement;
    fireEvent.click(dense);
    fireEvent.click(dense);
    expect(api.saveNotifications).toHaveBeenCalledTimes(1);
    expect(dense.checked).toBe(true);
    // Its own save is pending: the checkbox stays focusable, the other switches are locked.
    expect(dense.matches(':disabled')).toBe(false);
    expect((screen.getAllByRole('checkbox').filter((box) => box !== dense)[0] as HTMLInputElement).matches(':disabled')).toBe(true);
    pending.resolve({ ...view, settings: { ...view.settings, dense: true } });
    await waitFor(() => expect((dense as HTMLInputElement).disabled).toBe(false));
    expect(dense.checked).toBe(true);
    expect(api.saveNotifications).toHaveBeenCalledTimes(1);
  });

  it("goes back and tells the person when the save fails", async () => {
    const { api } = await renderSettings(true);
    api.saveNotifications.mockRejectedValue(
      new ApiError("boom", "Save failed badly.", 500),
    );
    const dense = (await screen.findByRole("checkbox", {
      name: /^(nhắc học dày đặc|frequent reminders)/i,
    })) as HTMLInputElement;
    fireEvent.click(dense);
    expect(dense.checked).toBe(true);
    expect(await screen.findByText(/save failed badly/i)).toBeTruthy();
    await waitFor(() => expect(dense.checked).toBe(false));
  });

  it("has no switch when the server does not support it", async () => {
    await renderSettings(false);
    expect(
      await screen.findByRole("checkbox", { name: /streak/i }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("checkbox", {
        name: /^(nhắc học dày đặc|frequent reminders)/i,
      }),
    ).toBeNull();
  });
});
