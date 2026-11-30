import "./env.js";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import sendHandler from "../api/send.js";
import statusHandler from "../api/status.js";

const routes = {
  "/api/send": sendHandler,
  "/api/status": statusHandler,
};

const server = createServer(async (req, res) => {
  const path = (req.url || "").split("?")[0];
  const handler = routes[path];
  if (!handler) {
    res.statusCode = 404;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ error: "Not found." }));
    return;
  }
  try {
    await handler(req, res);
  } catch (error) {
    console.error(error);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ error: "Something went wrong." }));
    }
  }
});

server.listen(8788, "127.0.0.1", () => {
  const vite = spawn(process.execPath, [fileURLToPath(new URL("../node_modules/vite/bin/vite.js", import.meta.url))], {
    stdio: "inherit",
    env: process.env,
  });
  vite.on("exit", (code) => {
    server.close();
    process.exit(code ?? 0);
  });
  const stop = () => {
    vite.kill("SIGTERM");
    server.close();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
});
