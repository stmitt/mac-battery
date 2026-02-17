import { execFile, spawnSync } from "node:child_process";

export type SystemMetrics = {
  cpuLoadPct: number | null;
  cpuPowerW: number | null;
  cpuPowerSupported: boolean;
};

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { encoding: "utf8" }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(stderr || err.message));
        return;
      }
      resolve(`${stdout}\n${stderr}`);
    });
  });
}

export async function getAdapterRatedWattage(): Promise<number | null> {
  try {
    const out = await run("system_profiler", ["SPPowerDataType"]);
    const m = out.match(/Wattage \(W\):\s*([0-9]+)/);
    if (!m) {
      return null;
    }
    return Number.parseInt(m[1], 10);
  } catch {
    return null;
  }
}

async function getCpuLoadPct(): Promise<number | null> {
  try {
    const [sumOut, coresOut] = await Promise.all([
      run("sh", ["-lc", "ps -A -o %cpu | awk 'NR>1 {s+=$1} END {print s+0}'"]),
      run("sysctl", ["-n", "hw.logicalcpu"]),
    ]);
    const sum = Number.parseFloat(sumOut.trim());
    const cores = Number.parseInt(coresOut.trim(), 10);
    if (Number.isNaN(sum) || Number.isNaN(cores) || cores <= 0) {
      return null;
    }
    return Math.max(0, Math.min(100, sum / cores));
  } catch {
    return null;
  }
}

async function getCpuPowerW(useSudo: boolean): Promise<{ value: number | null; supported: boolean }> {
  try {
    const cmd = useSudo ? "sudo" : "powermetrics";
    const args = useSudo ? ["-n", "powermetrics", "-n", "1", "--samplers", "cpu_power"] : ["-n", "1", "--samplers", "cpu_power"];
    const out = await run(cmd, args);
    const parsePower = (label: string): number | null => {
      const m = out.match(new RegExp(`${label}:\\s*([0-9.,]+)\\s*(m?W)`, "i"));
      if (!m) {
        return null;
      }
      const value = Number.parseFloat(m[1].replace(",", "."));
      if (Number.isNaN(value)) {
        return null;
      }
      return m[2].toLowerCase() === "mw" ? value / 1000 : value;
    };

    const cpu = parsePower("CPU\\s+Power");
    if (cpu !== null) {
      return { value: cpu, supported: true };
    }

    const processor = parsePower("Processor\\s+Power");
    if (processor !== null) {
      return { value: processor, supported: true };
    }

    const eCluster = parsePower("E-Cluster\\s+Power");
    const pCluster = parsePower("P-Cluster\\s+Power");
    if (eCluster !== null || pCluster !== null) {
      return { value: (eCluster ?? 0) + (pCluster ?? 0), supported: true };
    }

    return { value: null, supported: true };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg.includes("must be invoked as the superuser") || msg.includes("a password is required")) {
      return { value: null, supported: false };
    }
    return { value: null, supported: true };
  }
}

export function requestSudoAccess(): boolean {
  const result = spawnSync("sudo", ["-v"], { stdio: "inherit" });
  return result.status === 0;
}

export async function getSystemMetrics(useSudo: boolean): Promise<SystemMetrics> {
  const [cpuLoadPct, cpuPower] = await Promise.all([getCpuLoadPct(), getCpuPowerW(useSudo)]);
  return {
    cpuLoadPct,
    cpuPowerW: cpuPower.value,
    cpuPowerSupported: cpuPower.supported,
  };
}
