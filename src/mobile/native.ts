import { invoke } from "@tauri-apps/api/core";
import type { FolderNode } from "./tree";

export interface Picked {
  uri?: string;
  name?: string;
}

export const pickFolder = () => invoke<Picked>("pick_folder");
export const openDownloads = () => invoke<Picked & { denied?: boolean }>("open_downloads");
export const pickFile = () => invoke<Picked>("pick_file");
export const listFolder = (uri: string) => invoke<{ items: FolderNode[]; truncated: boolean }>("list_folder", { uri });
export const forgetFolder = (uri: string) => invoke("forget_folder", { uri });
export const takeOpened = () => invoke<Picked>("take_opened");
export const setBars = (dark: boolean, color: string) => invoke("set_bars", { dark, color });
export const leaveApp = () => invoke("leave_app");
export const readDocument = (uri: string) => invoke<ArrayBuffer>("read_document", { uri });
