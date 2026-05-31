import { useEffect } from "react";

export function usePlotAutofitListener(
  setPlotXMode: (v: "auto_fit") => void,
  setAutoScaleY: (v: boolean) => void,
  setChartYZoom: (v: number) => void,
  setChartVersion: (updater: (v: number) => number) => void,
) {
  useEffect(() => {
    const handler = () => {
      setPlotXMode("auto_fit");
      setAutoScaleY(true);
      setChartYZoom(1);
      setChartVersion((v) => v + 1);
    };
    window.addEventListener("octolink-plot-autofit", handler);
    return () => window.removeEventListener("octolink-plot-autofit", handler);
  }, []);
}
