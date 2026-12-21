import { check } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";

export interface UpdateUi {
  appName: string;
  notify: (message: string) => void;
  confirm: (message: string) => Promise<boolean>;
  tell: (message: string) => Promise<void>;
  /** 다시 시작해도 되는지(저장 안 한 문서 확인). false 면 설치하지 않는다 */
  readyToRestart: () => Promise<boolean>;
}

let running = false;

// manual 이면 결과(최신·실패)도 알린다. 자동 확인은 새 버전이 있을 때만 묻는다
export async function checkForUpdates(ui: UpdateUi, manual: boolean): Promise<void> {
  if (running) return;
  running = true;
  try {
    const update = await check();
    if (!update) {
      if (manual) await ui.tell("최신 버전입니다.");
      return;
    }
    const notes = update.body?.trim() ? `\n\n${update.body.trim().slice(0, 600)}` : "";
    const accepted = await ui.confirm(`${ui.appName} ${update.version} 이 나왔습니다(지금 ${update.currentVersion}).${notes}\n\n지금 업데이트할까요? 내려받은 뒤 앱을 다시 시작합니다.`);
    if (!accepted || !(await ui.readyToRestart())) return;
    let total = 0;
    let received = 0;
    await update.downloadAndInstall((event) => {
      if (event.event === "Started") total = event.data.contentLength ?? 0;
      else if (event.event === "Progress") {
        received += event.data.chunkLength;
        ui.notify(total ? `업데이트 내려받는 중 ${Math.floor((received / total) * 100)}%` : "업데이트 내려받는 중…");
      } else ui.notify("업데이트 설치 중…");
    });
    await relaunch();
  } catch (error) {
    if (manual) await ui.tell(`업데이트를 확인하지 못했습니다.\n${error}`);
  } finally {
    running = false;
  }
}
