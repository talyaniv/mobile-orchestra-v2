import type { NextConfig } from "next";
import { networkInterfaces } from "node:os";

// Next 16 blocks cross-origin requests to its dev-only resources (JS chunks,
// HMR) by default. Phones on the LAN load the app from this machine's LAN IP,
// so allow those addresses in dev; otherwise the page renders but never
// hydrates and the Start button does nothing. Has no effect in production.
function lanAddresses(): string[] {
  return Object.values(networkInterfaces())
    .flat()
    .filter((iface) => iface && iface.family === "IPv4" && !iface.internal)
    .map((iface) => iface!.address);
}

const nextConfig: NextConfig = {
  devIndicators: false,
  allowedDevOrigins: lanAddresses(),
};

export default nextConfig;
