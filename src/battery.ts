import { execFile } from "node:child_process";

export type BatteryReading = {
  timestampMs: number;
  watts: number;
  rawWatts: number;
  amperageMa: number;
  voltageMv: number;
  isCharging: boolean;
  externalConnected: boolean;
  stateOfCharge: number | null;
  cycleCount: number | null;
};

function parseField(raw: string, key: string): string | null {
  const match = raw.match(new RegExp(`"${key}" = ([^\\n]+)`));
  if (!match) {
    return null;
  }
  return match[1].trim();
}

function parseIntField(raw: string, key: string): number | null {
  const field = parseField(raw, key);
  if (!field) {
    return null;
  }
  const num = Number.parseInt(field, 10);
  return Number.isNaN(num) ? null : num;
}

function parseBoolField(raw: string, key: string): boolean | null {
  const match = raw.match(new RegExp(`"${key}" = (Yes|No)`));
  if (!match) {
    return null;
  }
  return match[1] === "Yes";
}

function parseSigned64(rawNumber: string): number {
  const unsigned = BigInt(rawNumber);
  const maxSigned64 = (1n << 63n) - 1n;
  const signed = unsigned > maxSigned64 ? unsigned - (1n << 64n) : unsigned;
  return Number(signed);
}

export async function getBatteryReading(): Promise<BatteryReading> {
  const raw = await new Promise<string>((resolve, reject) => {
    execFile("ioreg", ["-r", "-c", "AppleSmartBattery", "-d", "1"], { encoding: "utf8" }, (err, stdout) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(stdout);
    });
  });

  const amperageRaw = parseField(raw, "InstantAmperage");
  const voltageMv = parseIntField(raw, "Voltage");
  const isCharging = parseBoolField(raw, "IsCharging");
  const externalConnected = parseBoolField(raw, "ExternalConnected");
  const stateOfChargeDirect = parseIntField(raw, "StateOfCharge");
  const currentCapacity = parseIntField(raw, "CurrentCapacity");
  const maxCapacity = parseIntField(raw, "MaxCapacity");
  const rawCurrentCapacity = parseIntField(raw, "AppleRawCurrentCapacity");
  const nominalChargeCapacity = parseIntField(raw, "NominalChargeCapacity");
  const cycleCount = parseIntField(raw, "CycleCount");

  if (amperageRaw === null || voltageMv === null || isCharging === null || externalConnected === null) {
    throw new Error("Missing battery fields from ioreg output");
  }

  const amperageMa = parseSigned64(amperageRaw);
  const rawWatts = (amperageMa * voltageMv) / 1_000_000;
  const watts = isCharging ? Math.abs(rawWatts) : -Math.abs(rawWatts);
  let stateOfCharge: number | null = stateOfChargeDirect;

  if (stateOfCharge === null && currentCapacity !== null) {
    if (maxCapacity !== null && maxCapacity > 0 && maxCapacity > 100) {
      stateOfCharge = Math.round((currentCapacity / maxCapacity) * 100);
    } else {
      stateOfCharge = currentCapacity;
    }
  }

  if (stateOfCharge === null && rawCurrentCapacity !== null && nominalChargeCapacity !== null && nominalChargeCapacity > 0) {
    stateOfCharge = Math.round((rawCurrentCapacity / nominalChargeCapacity) * 100);
  }

  if (stateOfCharge !== null) {
    stateOfCharge = Math.max(0, Math.min(100, stateOfCharge));
  }

  return {
    timestampMs: Date.now(),
    watts,
    rawWatts,
    amperageMa,
    voltageMv,
    isCharging,
    externalConnected,
    stateOfCharge,
    cycleCount,
  };
}
