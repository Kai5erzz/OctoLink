import { useState, useEffect, useCallback, useMemo } from "react";
import { listSourceFiles } from "../app/tauriApi";
import type { SourceFileEntry } from "../app/tauriApi";

interface FileTreePanelProps {
  t: Record<string, string>;
  sourceRoot: string;
  onFileSelect: (relativePath: string) => void;
  currentFile?: string | null;
}

interface TreeNode {
  name: string;
  path: string;
  isDir: boolean;
  children?: TreeNode[];
}

/** Build a flat list of SourceFileEntry into a tree structure */
function buildTree(entries: SourceFileEntry[]): TreeNode[] {
  const root: TreeNode[] = [];
  const dirMap = new Map<string, TreeNode>();

  // Sort: dirs first, then files
  const sorted = [...entries].sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  });

  for (const entry of sorted) {
    const parts = entry.path.replace(/\\/g, "/").split("/");
    let currentChildren = root;

    // Navigate/create parent directories
    for (let i = 0; i < parts.length - (entry.isDir ? 0 : 1); i++) {
      const partPath = parts.slice(0, i + 1).join("/");
      let dir = dirMap.get(partPath);
      if (!dir) {
        dir = { name: parts[i], path: partPath, isDir: true, children: [] };
        dirMap.set(partPath, dir);
        currentChildren.push(dir);
      }
      if (!dir.children) dir.children = [];
      currentChildren = dir.children;
    }

    if (!entry.isDir) {
      currentChildren.push({
        name: entry.name,
        path: entry.path,
        isDir: false,
      });
    }
  }

  return root;
}

function FileTreeNode({
  node,
  depth,
  onFileSelect,
  currentFile,
  t,
}: {
  node: TreeNode;
  depth: number;
  onFileSelect: (path: string) => void;
  currentFile?: string | null;
  t: Record<string, string>;
}) {
  const [expanded, setExpanded] = useState(depth < 2);

  if (node.isDir) {
    return (
      <div className="inspector-tree-dir">
        <div
          className="inspector-tree-dir-header"
          style={{ paddingLeft: 8 + depth * 14 }}
          onClick={() => setExpanded((v) => !v)}
        >
          <span className="inspector-tree-arrow">{expanded ? "▼" : "▶"}</span>
          <span className="inspector-tree-dir-icon">📁</span>
          <span className="inspector-tree-dir-name">{node.name}</span>
        </div>
        {expanded && node.children && (
          <div className="inspector-tree-dir-children">
            {node.children.map((child) => (
              <FileTreeNode
                key={child.path}
                node={child}
                depth={depth + 1}
                onFileSelect={onFileSelect}
                currentFile={currentFile}
                t={t}
              />
            ))}
          </div>
        )}
      </div>
    );
  }

  const isActive = currentFile && normalizeForMatch(node.path).endsWith(normalizeForMatch(currentFile));
  const ext = node.name.split(".").pop()?.toLowerCase() ?? "";
  const icon = getFileIcon(ext);

  return (
    <div
      className={`inspector-tree-file${isActive ? " active" : ""}`}
      style={{ paddingLeft: 8 + depth * 14 }}
      onClick={() => onFileSelect(node.path)}
      title={node.path}
    >
      <span className="inspector-tree-file-icon">{icon}</span>
      <span className="inspector-tree-file-name">{node.name}</span>
    </div>
  );
}

function getFileIcon(ext: string): string {
  switch (ext) {
    case "c": return "🇨";
    case "h": return "🇭";
    case "cpp": case "hpp": case "cc": case "cxx": return "➕";
    case "s": case "S": case "asm": return "⚙";
    case "ld": case "lds": return "🔗";
    case "rs": return "🦀";
    case "py": return "🐍";
    case "json": return "📋";
    case "md": return "📝";
    case "toml": case "yaml": case "yml": return "⚙";
    default: return "📄";
  }
}

export function FileTreePanel({ t, sourceRoot, onFileSelect, currentFile }: FileTreePanelProps) {
  const [entries, setEntries] = useState<SourceFileEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadFiles = useCallback(async () => {
    if (!sourceRoot) {
      setEntries([]);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const result = await listSourceFiles(sourceRoot, 10);
      setEntries(result);
    } catch (err) {
      setError(String(err));
      setEntries([]);
    } finally {
      setLoading(false);
    }
  }, [sourceRoot]);

  useEffect(() => {
    void loadFiles();
  }, [loadFiles]);

  const tree = useMemo(() => buildTree(entries), [entries]);

  if (!sourceRoot) {
    return (
      <div className="inspector-empty-panel">
        <span className="inspector-empty-icon">📂</span>
        <span>{t.noSourceRoot}</span>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="inspector-empty-panel">
        <span className="inspector-empty-icon">⏳</span>
        <span>{t.loadingSource}</span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="inspector-empty-panel">
        <span className="inspector-empty-icon">⚠</span>
        <span>{error}</span>
      </div>
    );
  }

  if (entries.length === 0) {
    return (
      <div className="inspector-empty-panel">
        <span className="inspector-empty-icon">📂</span>
        <span>{t.noFiles ?? "No source files found"}</span>
      </div>
    );
  }

  return (
    <div className="inspector-file-tree">
      <div className="inspector-file-tree-header">
        <span className="inspector-file-tree-title">{t.fileTree ?? "文件树"}</span>
        <button
          className="inspector-toolbar-btn"
          onClick={loadFiles}
          title={t.refresh ?? "Refresh"}
        >
          🔄
        </button>
      </div>
      <div className="inspector-file-tree-body">
        {tree.map((node) => (
          <FileTreeNode
            key={node.path}
            node={node}
            depth={0}
            onFileSelect={onFileSelect}
            currentFile={currentFile}
            t={t}
          />
        ))}
      </div>
    </div>
  );
}

function normalizeForMatch(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
}
