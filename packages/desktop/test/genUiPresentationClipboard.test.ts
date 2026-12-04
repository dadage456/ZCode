import type { BrowserWindow, WebContents } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Electron 43（macOS 12 分支）的剪贴板是同步 API：readImage 直接返回 NativeImage，
// 没有 Electron 44 的 read()/ClipboardItem 异步链路；夹具单测按同步语义 mock。
const mocks = vi.hoisted(() => ({
  readImage: vi.fn(),
  clear: vi.fn(),
  readText: vi.fn(),
  writeText: vi.fn(),
}));
vi.mock("electron", () => ({
  BrowserWindow: class {},
  clipboard: {
    readImage: mocks.readImage,
    clear: mocks.clear,
    readText: mocks.readText,
    writeText: mocks.writeText,
  },
  webContents: {},
}));

import {
  checkCopyButton,
  checkStaleCapture,
} from "../scripts/gen-ui-fixture/presentation-checks.js";

const clipboardImage = (empty: boolean) => ({
  isEmpty: () => empty,
  getSize: () => ({ width: 64, height: 64 }),
});
const buttonState = { title: "Copy", label: "Copy", icon: "image", disabled: false };

function fixtureWindow() {
  return {
    webContents: {
      executeJavaScript: vi.fn(async (script: string) =>
        script.includes("new Promise") ? true : buttonState,
      ),
    },
  } as unknown as BrowserWindow;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.readImage.mockReturnValue(clipboardImage(false));
  mocks.readText.mockReturnValue("capture-stale-sentinel");
});

describe("Gen UI 原生复制夹具的 Electron 43 同步剪贴板读取", () => {
  it("同步 readImage()，验证两次复制和按钮状态恢复，不依赖 Electron 44 的异步 API", async () => {
    await checkCopyButton(fixtureWindow());
    expect(mocks.clear).toHaveBeenCalledTimes(2);
    expect(mocks.readImage).toHaveBeenCalledTimes(2);
  });

  it("剪贴板没有图像时失败，不能把空图像当作截图", async () => {
    mocks.readImage.mockReturnValue(clipboardImage(true));
    await expect(checkCopyButton(fixtureWindow())).rejects.toThrow();
    expect(mocks.clear).toHaveBeenCalledTimes(1);
    expect(mocks.readImage).toHaveBeenCalledTimes(1);
  });

  it("第二次复制读到空图像时仍失败，保留每次复制的非空断言", async () => {
    mocks.readImage
      .mockReturnValueOnce(clipboardImage(false))
      .mockReturnValueOnce(clipboardImage(true));
    await expect(checkCopyButton(fixtureWindow())).rejects.toThrow();
    expect(mocks.clear).toHaveBeenCalledTimes(2);
    expect(mocks.readImage).toHaveBeenCalledTimes(2);
  });

  function staleCaptureFixture() {
    const guest = { capturePage: vi.fn(async () => ({})) };
    let result: Promise<string>;
    const executeJavaScript = vi.fn(async (script: string) => {
      if (script.startsWith("window.copyResult=")) {
        result = guest.capturePage().then(() => "Sandbox capture is no longer available");
        return "pending";
      }
      if (script === "window.copyResult") return result;
      return undefined;
    });
    return {
      guest: guest as unknown as WebContents,
      win: { webContents: { executeJavaScript } } as unknown as BrowserWindow,
      executeJavaScript,
    };
  }

  it("同步写入文本哨兵，保留旧捕获拒绝后剪贴板不变的断言", async () => {
    const { win, guest } = staleCaptureFixture();
    await checkStaleCapture(win, guest);
    expect(mocks.writeText).toHaveBeenCalledWith("capture-stale-sentinel");
    expect(mocks.readText).toHaveBeenCalledTimes(1);
  });

  it("哨兵写入发生在任何捕获脚本之前，旧捕获不能覆盖哨兵", async () => {
    const { win, guest, executeJavaScript } = staleCaptureFixture();
    mocks.writeText.mockImplementation(() => {
      // 同步 API 没有时序间隙；不变式改为：写入哨兵那一刻还没有执行任何捕获脚本。
      expect(executeJavaScript).not.toHaveBeenCalled();
    });
    await checkStaleCapture(win, guest);
    expect(mocks.writeText).toHaveBeenCalledTimes(1);
  });
});
