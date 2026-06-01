import { open } from "@tauri-apps/plugin-dialog";

export async function pickFile(setter: (v: string) => void, filters?: { name: string; extensions: string[] }[]) {
  try {
    const result = await open({ multiple: false, filters }) as string | string[] | null;
    if (typeof result === "string") setter(result);
    else if (Array.isArray(result) && result.length > 0) setter(result[0]);
  } catch { /* user cancelled */ }
}

export async function pickDirectory(setter: (v: string) => void) {
  try {
    const result = await open({ directory: true }) as string | null;
    if (typeof result === "string") setter(result);
  } catch { /* user cancelled */ }
}
