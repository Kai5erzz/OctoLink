import React from "react";

export class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error("[OctoLink] React render error:", error, info);
  }

  private resetLayoutAndReload = () => {
    localStorage.removeItem("octolink.dockPanels");
    localStorage.removeItem("octolink.dockPanels.v2");
    localStorage.removeItem("octolink.dockPanels.v3");
    localStorage.removeItem("octolink.dockPanels.v4");
    window.location.reload();
  };

  render() {
    if (!this.state.error) return this.props.children;

    return (
      <div
        style={{
          height: "100vh",
          padding: 24,
          fontFamily: "sans-serif",
          background: "#15110d",
          color: "#f4eadc",
        }}
      >
        <h1>OctoLink Render Error</h1>
        <p>This is usually caused by a layout state or component rendering issue.</p>
        <pre
          style={{
            whiteSpace: "pre-wrap",
            background: "#211a14",
            border: "1px solid #443526",
            padding: 12,
            borderRadius: 8,
            maxHeight: 360,
            overflow: "auto",
          }}
        >
          {String(this.state.error?.stack || this.state.error?.message || this.state.error)}
        </pre>
        <button onClick={this.resetLayoutAndReload}>
          Clear Layout Cache and Reload
        </button>
      </div>
    );
  }
}
