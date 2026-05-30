import type { VariableTreeNode } from "../types/symbols";

export function normalizeFsPath(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+/g, "/");
}

export function basenamePath(path: string): string {
  const parts = normalizeFsPath(path).split("/").filter(Boolean);
  return parts[parts.length - 1] || path;
}

export function isInvalidVariableNode(node: VariableTreeNode): boolean {
  const name = node.name.trim();
  const expr = node.expression.trim();
  if (!name || !expr) return true;
  if (name === "File" || expr === "File") return true;
  if (name.endsWith("variables:") || expr.endsWith("variables:")) return true;
  if (expr.startsWith("/") || expr.startsWith("\\")) return true;
  if (expr.includes("gnu-tools") || expr.includes("newlib") || expr.includes("arm-none-eabi")) return true;
  return false;
}

export function findNodeById(nodes: VariableTreeNode[], id: string): VariableTreeNode | null {
  for (const n of nodes) {
    if (n.id === id) return n;
    if (n.children) {
      const found = findNodeById(n.children, id);
      if (found) return found;
    }
  }
  return null;
}

export function getVariableNodeSourceKey(node: VariableTreeNode): string {
  return node.sourcePath || node.sourceFile || "unknown";
}

export function displaySourceFileName(pathOrName: string, allFilesLabel: string, unknownSourceLabel: string): string {
  if (!pathOrName) return "unknown";
  const trimmed = pathOrName.trim();
  if (!trimmed) return "unknown";
  if (trimmed === "all" || trimmed === allFilesLabel) return allFilesLabel;
  if (trimmed === "unknown") return unknownSourceLabel;
  const normalized = trimmed.replace(/\\/g, "/");
  const parts = normalized.split("/").filter(Boolean);
  if (parts.length === 0) return trimmed;
  if (parts.length >= 3) return `${parts[parts.length - 3]}/${parts[parts.length - 2]}/${parts[parts.length - 1]}`;
  if (parts.length >= 2) return `${parts[parts.length - 2]}/${parts[parts.length - 1]}`;
  return parts[0];
}

export function getSourceDisplayPath(sourceKey: string, projectRoot: string, allFilesLabel: string, unknownSourceLabel: string): string {
  const key = normalizeFsPath(sourceKey);
  const root = normalizeFsPath(projectRoot);

  if (key === "all") return allFilesLabel;
  if (key === "unknown") return unknownSourceLabel;

  let relative = key;

  if (root && key.toLowerCase().startsWith(root.toLowerCase() + "/")) {
    relative = key.slice(root.length + 1);
  }

  const markers = [
    "/Core/", "/User/", "/Drivers/", "/Middlewares/",
    "/USB_DEVICE/", "/CommonTables/", "/Src/", "/task/",
    "/bsp/", "/components/", "/application/", "/Application/",
  ];

  for (const marker of markers) {
    const idx = relative.indexOf(marker);
    if (idx >= 0) {
      relative = relative.slice(idx + 1);
      break;
    }
  }

  const parts = relative.split("/").filter(Boolean);
  if (parts.length > 5) {
    relative = parts.slice(-5).join("/");
  }

  return relative || key;
}
