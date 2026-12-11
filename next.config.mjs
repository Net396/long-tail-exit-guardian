/** @type {import('next').NextConfig} */
const nextConfig = {
  // The deterministic engine in src/core is shared verbatim with the CLI;
  // API routes import it directly (server-side only).
  serverExternalPackages: ["@solana/web3.js", "@solana/spl-token"],
  webpack: (config) => {
    // Core modules use Node-ESM ".js" import specifiers for ".ts" files
    // (so tsx/Node run them directly); teach webpack the same mapping.
    config.resolve.extensionAlias = {
      ".js": [".ts", ".tsx", ".js"],
      ".mjs": [".mts", ".mjs"],
    };
    return config;
  },
};
export default nextConfig;
