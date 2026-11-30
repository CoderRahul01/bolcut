import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const { app } = await buildApp(config, { logger: true });

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, "Shutting down API server");
    await app.close();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  try {
    await app.listen({ port: config.port, host: config.host });
  } catch (err) {
    app.log.error(err, "Failed to start API server");
    process.exit(1);
  }
}

void main();
