import { useState, useEffect } from "react";
import type { I18nDict } from "../../app/i18n";
import type { SetupClaudeProjectResult } from "../../types/gdb";
import { getDefaultMcpProxyPath, setupClaudeOctolinkProject } from "../../app/tauriApi";
import { pickDirectory } from "../../app/filePickerHelpers";

export function ClaudeProjectSetupModal({
  t,
  onClose,
  setProfileMessage,
}: {
  t: I18nDict;
  onClose: () => void;
  setProfileMessage: (msg: { type: "error" | "info" | "success"; text: string } | null) => void;
}) {
  const [projectPath, setProjectPath] = useState("");
  const [installSkill, setInstallSkill] = useState(true);
  const [configuring, setConfiguring] = useState(false);
  const [result, setResult] = useState<SetupClaudeProjectResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [defaultProxyPath, setDefaultProxyPath] = useState("");

  useEffect(() => {
    getDefaultMcpProxyPath()
      .then(setDefaultProxyPath)
      .catch(() => setDefaultProxyPath(""));
  }, []);

  const handleConfigure = async () => {
    if (!projectPath.trim()) return;
    setConfiguring(true);
    setError(null);
    setResult(null);
    try {
      const res = await setupClaudeOctolinkProject({
        projectPath: projectPath.trim(),
        installSkill,
        proxyPath: defaultProxyPath || undefined,
      });
      setResult(res);
      if (res.success) {
        setProfileMessage({ type: "success", text: t.claudeSetupSuccess });
      } else {
        setError(res.error || t.claudeSetupFailed);
        setProfileMessage({ type: "error", text: t.claudeSetupFailed });
      }
    } catch (err) {
      const msg = String(err);
      setError(msg);
      setProfileMessage({ type: "error", text: t.claudeSetupFailed });
    } finally {
      setConfiguring(false);
    }
  };

  return (
    <div className="settings-backdrop" onClick={onClose}>
      <div className="settings-modal claude-setup-modal" onClick={(e) => e.stopPropagation()}>
        <div className="settings-header">
          <h2>{t.claudeProjectSetup}</h2>
          <button className="settings-close" onClick={onClose}>&times;</button>
        </div>
        <div className="claude-setup-body">
          <p className="claude-setup-hint">{t.claudeProjectSetupHint}</p>

          <div className="ab-field-grid">
            <div className="ab-field">
              <label className="ab-field-label">{t.claudeProjectPath}</label>
              <div className="path-input-row">
                <input
                  type="text"
                  value={projectPath}
                  onChange={(e) => setProjectPath(e.target.value)}
                  placeholder={t.claudeProjectPathPlaceholder}
                  disabled={configuring}
                />
                <button
                  className="browse-button"
                  onClick={() => pickDirectory(setProjectPath)}
                  disabled={configuring}
                >
                  {t.browse}
                </button>
              </div>
            </div>
          </div>

          <label className="settings-checkbox">
            <input
              type="checkbox"
              checked={installSkill}
              onChange={(e) => setInstallSkill(e.target.checked)}
              disabled={configuring}
            />
            <span>{t.claudeInstallSkill}</span>
          </label>

          {defaultProxyPath && (
            <div className="ab-meta-row">
              <span className="ab-meta-item">
                <span className="ab-meta-label">Proxy</span>
                <span className="ab-meta-value ab-meta-mono">{defaultProxyPath}</span>
              </span>
            </div>
          )}

          {error && <div className="error">{error}</div>}

          {result && result.success && (
            <div className="claude-setup-result">
              <div className="ab-meta-row">
                <span className="ab-meta-item">
                  <span className="ab-meta-label">{t.claudeProjectPath}</span>
                  <span className="ab-meta-value">{result.projectPath}</span>
                </span>
                <span className="ab-meta-item">
                  <span className="ab-meta-label">MCP</span>
                  <span className="ab-meta-value ab-meta-mono">{result.mcpHost}:{result.port}</span>
                </span>
              </div>
              {result.filesGenerated && result.filesGenerated.length > 0 && (
                <div className="ab-meta-row">
                  <span className="ab-meta-item">
                    <span className="ab-meta-label">{t.generatedFiles}</span>
                    <span className="ab-meta-value">
                      {result.filesGenerated.join(", ")}
                    </span>
                  </span>
                </div>
              )}
            </div>
          )}

          <div className="ab-footer">
            <div className="ab-footer-actions">
              <button
                className="btn-sm btn-accent"
                onClick={handleConfigure}
                disabled={configuring || !projectPath.trim()}
              >
                {configuring ? t.claudeConfiguring : t.claudeConfigureProject}
              </button>
              <button className="btn-sm btn-secondary" onClick={onClose}>
                {t.cancel}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
