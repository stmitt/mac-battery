#!/usr/bin/env node
import React, { useEffect, useMemo, useState } from "react";
import { Box, render, Text, useApp, useInput, useStdout, useStdin } from "ink";
import * as asciichart from "asciichart";
import { BatteryReading, getBatteryReading } from "./battery.js";
import { getAdapterRatedWattage, getSystemMetrics, requestSudoAccess, SystemMetrics } from "./metrics.js";

const DEFAULT_INTERVAL_MS = 500;
const MIN_INTERVAL_MS = 100;
const MAX_INTERVAL_MS = 3000;

function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}h ${m}m ${s}s`;
  }
  if (m > 0) {
    return `${m}m ${s}s`;
  }
  return `${s}s`;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const i = (sorted.length - 1) * p;
  const lower = Math.floor(i);
  const upper = Math.ceil(i);
  if (lower === upper) {
    return sorted[lower];
  }
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (i - lower);
}

function resampleSeries(values: number[], targetPoints: number): number[] {
  if (values.length <= targetPoints) {
    return values;
  }
  const result: number[] = [];
  const chunk = values.length / targetPoints;
  for (let i = 0; i < targetPoints; i += 1) {
    const start = Math.floor(i * chunk);
    const end = Math.max(start + 1, Math.floor((i + 1) * chunk));
    const slice = values.slice(start, end);
    const avg = slice.reduce((a, b) => a + b, 0) / slice.length;
    result.push(avg);
  }
  return result;
}

function statColor(value: number): "green" | "red" | "yellow" {
  if (value >= 0) {
    return "green";
  }
  if (value <= -20) {
    return "red";
  }
  return "yellow";
}

function movingArrow(frame: number, width: number): string {
  const w = Math.max(8, width);
  const dot = frame % w;
  let out = "";
  for (let i = 0; i < w; i += 1) {
    out += i === dot ? "●" : "─";
  }
  return out;
}

function formatW(value: number): string {
  return `${value >= 0 ? "+" : ""}${value.toFixed(2)} W`;
}

function App(): React.JSX.Element {
  const { exit } = useApp();
  const { stdout } = useStdout();
  const { setRawMode } = useStdin();
  const [readings, setReadings] = useState<BatteryReading[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [intervalMs, setIntervalMs] = useState<number>(DEFAULT_INTERVAL_MS);
  const [sessionStartMs] = useState(() => Date.now());
  const [frame, setFrame] = useState(0);
  const [useSudoMetrics, setUseSudoMetrics] = useState(false);
  const [sudoStatus, setSudoStatus] = useState<string | null>(null);
  const [adapterRatedW, setAdapterRatedW] = useState<number | null>(null);
  const [system, setSystem] = useState<SystemMetrics>({
    cpuLoadPct: null,
    cpuPowerW: null,
    cpuPowerSupported: true,
  });

  useInput((input) => {
    if (input === "q") {
      exit();
      return;
    }
    if (input === "c") {
      setReadings([]);
      setError(null);
      return;
    }
    if (input === "+") {
      setIntervalMs((prev) => Math.min(MAX_INTERVAL_MS, prev + 100));
      return;
    }
    if (input === "-") {
      setIntervalMs((prev) => Math.max(MIN_INTERVAL_MS, prev - 100));
      return;
    }
    if (input === "s") {
      setSudoStatus("Requesting sudo credentials...");
      setRawMode(false);
      const ok = requestSudoAccess();
      setRawMode(true);
      if (ok) {
        setUseSudoMetrics(true);
        setSudoStatus("sudo enabled for CPU power metrics.");
      } else {
        setSudoStatus("sudo request cancelled or failed.");
      }
      setTimeout(() => setSudoStatus(null), 4000);
    }
  });

  useEffect(() => {
    let alive = true;
    const sample = async (): Promise<void> => {
      try {
        const reading = await getBatteryReading();
        if (!alive) {
          return;
        }
        setReadings((prev) => [...prev, reading].slice(-3600));
        setError(null);
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        setError(message);
      }
    };

    sample();
    const timer = setInterval(sample, intervalMs);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [intervalMs]);

  useEffect(() => {
    let alive = true;
    getAdapterRatedWattage().then((w) => {
      if (alive) {
        setAdapterRatedW(w);
      }
    });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    const pull = async (): Promise<void> => {
      const m = await getSystemMetrics(useSudoMetrics);
      if (alive) {
        setSystem(m);
      }
    };
    pull();
    const t = setInterval(pull, 3000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [useSudoMetrics]);

  useEffect(() => {
    const t = setInterval(() => setFrame((f) => f + 1), 120);
    return () => clearInterval(t);
  }, []);

  const stats = useMemo(() => {
    const watts = readings.map((r) => r.watts);
    const now = readings[readings.length - 1];
    const avg = watts.length === 0 ? 0 : watts.reduce((a, b) => a + b, 0) / watts.length;
    const min = watts.length === 0 ? 0 : Math.min(...watts);
    const max = watts.length === 0 ? 0 : Math.max(...watts);
    const p95 = percentile(watts, 0.95);
    const tailCount = Math.min(20, watts.length);
    const trend = tailCount >= 2 ? watts.at(-1)! - watts.at(-tailCount)! : 0;
    let netWh = 0;
    for (let i = 1; i < readings.length; i += 1) {
      const dtSec = (readings[i].timestampMs - readings[i - 1].timestampMs) / 1000;
      const avgW = (readings[i].watts + readings[i - 1].watts) / 2;
      netWh += (avgW * dtSec) / 3600;
    }
    return { now, avg, min, max, p95, trend, netWh };
  }, [readings]);

  const wattsData = readings.map((r) => r.watts);
  const graphWidth = Math.max(20, (stdout.columns ?? 80) - 18);
  const graphHeight = 8;
  const chart = useMemo(() => {
    if (wattsData.length < 2) {
      return "collecting samples...";
    }
    const series = resampleSeries(wattsData, graphWidth);
    return asciichart.plot(series, { height: graphHeight });
  }, [wattsData, graphWidth]);
  const chartMin = wattsData.length > 0 ? Math.min(...wattsData) : 0;
  const chartMax = wattsData.length > 0 ? Math.max(...wattsData) : 0;
  const now = stats.now;
  const source = now ? (now.externalConnected ? "plugged in" : "on battery") : "unknown";
  const chargeState = now ? (now.isCharging ? "charging" : "not charging") : "unknown";
  const sampleRate = useMemo(() => {
    if (readings.length < 2) {
      return "-";
    }
    const tail = readings.slice(-10);
    let totalGap = 0;
    for (let i = 1; i < tail.length; i += 1) {
      totalGap += tail[i].timestampMs - tail[i - 1].timestampMs;
    }
    const avgGap = totalGap / (tail.length - 1);
    return `${(1000 / Math.max(1, avgGap)).toFixed(2)} Hz`;
  }, [readings]);

  const batteryChargeW = now ? Math.max(0, now.watts) : 0;
  const cpuPowerW = system.cpuPowerW ?? 0;
  const chargerLowerBoundW = now && now.externalConnected ? batteryChargeW + cpuPowerW : null;

  const flowArrow = movingArrow(frame, 14);

  return (
    <Box flexDirection="column" paddingX={1}>
      <Text bold color="cyan">
        Mac Battery Power TUI
      </Text>
      <Text dimColor>
        q quit | c clear history | s sudo | +/- interval ({intervalMs}ms) | runtime {formatDuration(Date.now() - sessionStartMs)}
      </Text>
      {sudoStatus && (
        <Text color="yellow">{sudoStatus}</Text>
      )}

      <Box marginTop={1} borderStyle="round" borderColor="gray" paddingX={1}>
        <Text color={statColor(stats.avg)}>{chart}</Text>
      </Box>
      <Text dimColor>
        graph range {chartMin.toFixed(2)} W to {chartMax.toFixed(2)} W
      </Text>

      <Box marginTop={1}>
        <Text color={statColor(now?.watts ?? 0)}>Now {formatW(now?.watts ?? 0)}</Text>
        <Text> | Avg {stats.avg.toFixed(2)} W</Text>
        <Text> | Min {stats.min.toFixed(2)} W</Text>
        <Text> | Max {stats.max.toFixed(2)} W</Text>
        <Text> | P95 {stats.p95.toFixed(2)} W</Text>
      </Box>

      <Box>
        <Text>Trend20 </Text>
        <Text color={statColor(stats.trend)}>{formatW(stats.trend)}</Text>
        <Text> | Net energy {stats.netWh >= 0 ? "+" : ""}{stats.netWh.toFixed(4)} Wh</Text>
        <Text> | Samples {readings.length}</Text>
        <Text> | Rate {sampleRate}</Text>
      </Box>

      <Box marginTop={1}>
        <Text>{chargeState}</Text>
        <Text> | {source}</Text>
        <Text> | SoC {now?.stateOfCharge ?? "-"}%</Text>
        <Text> | Cycles {now?.cycleCount ?? "-"}</Text>
      </Box>
      <Box>
        <Text>Current {now ? `${now.amperageMa} mA` : "-"}</Text>
        <Text> | Voltage {now ? `${now.voltageMv} mV` : "-"}</Text>
        <Text> | Raw {now ? formatW(now.rawWatts) : "-"}</Text>
      </Box>

      <Box marginTop={1}>
        <Text bold>Power Flow</Text>
      </Box>
      {now?.externalConnected ? (
        <>
          <Box>
            <Text>AC {adapterRatedW !== null ? `${adapterRatedW}W rated` : "unknown"} </Text>
            <Text color="cyan">{flowArrow}</Text>
            <Text> System</Text>
          </Box>
          <Box>
            <Text>System </Text>
            <Text color="green">{flowArrow}</Text>
            <Text> Battery {formatW(now.watts)}</Text>
          </Box>
          <Box>
            <Text>CPU load {system.cpuLoadPct !== null ? `${system.cpuLoadPct.toFixed(1)}%` : "?"}</Text>
            <Text> | CPU power {system.cpuPowerW !== null ? `${system.cpuPowerW.toFixed(2)} W` : "unavailable without sudo"}</Text>
          </Box>
        </>
      ) : (
        <>
          <Box>
            <Text>Battery {formatW(now?.watts ?? 0)} </Text>
            <Text color="yellow">{flowArrow}</Text>
            <Text> System</Text>
          </Box>
          <Box>
            <Text>CPU load {system.cpuLoadPct !== null ? `${system.cpuLoadPct.toFixed(1)}%` : "?"}</Text>
            <Text> | CPU power {system.cpuPowerW !== null ? `${system.cpuPowerW.toFixed(2)} W` : "unavailable without sudo"}</Text>
          </Box>
        </>
      )}

      <Box>
        <Text>Charger output now: </Text>
        {chargerLowerBoundW === null ? (
          <Text>n/a (on battery)</Text>
        ) : (
          <Text>
            at least {chargerLowerBoundW.toFixed(2)} W
            {adapterRatedW !== null ? `, at most about ${adapterRatedW.toFixed(0)} W (adapter rating)` : ""}
          </Text>
        )}
      </Box>
      <Box>
        <Text>To battery now: {batteryChargeW.toFixed(2)} W</Text>
        <Text> | CPU measured: {system.cpuPowerW !== null ? `${system.cpuPowerW.toFixed(2)} W` : "no direct reading (needs sudo)"}</Text>
      </Box>
      <Box>
        <Text>Remaining (display/GPU/SSD + conversion losses): </Text>
        <Text>
          {chargerLowerBoundW !== null && adapterRatedW !== null
            ? `between 0 and ${(adapterRatedW - chargerLowerBoundW).toFixed(2)} W`
            : "not directly measurable from user-level APIs"}
        </Text>
      </Box>

      {!system.cpuPowerSupported && (
        <Box>
          <Text dimColor>Tip: press s to grant sudo and enable direct CPU power via powermetrics.</Text>
        </Box>
      )}

      {error && (
        <Box marginTop={1}>
          <Text color="red">Error: {error}</Text>
        </Box>
      )}
    </Box>
  );
}

render(<App />);
