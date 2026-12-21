const { port, cors: corsOptions, isProdLike } = require("./config");
const express = require("express");
const cors = require("cors");
const path = require("path");
const cookieParser = require("cookie-parser");
const http = require("http");

const chatWebsocket = require("./websocket/chatWebsocket.js");
const errorHandler = require("./middlewares/errorHandler.js");
const mongo = require("./infra/database/mongoose.js");
const app = express();

app.use(express.json());
app.use(cookieParser());
app.use(cors(corsOptions));
if (isProdLike) {
  app.set("trust proxy", 1);
}

app.get("/api/health", (req, res) => {
  const dbUp = mongo.isConnected();
  res
    .status(dbUp ? 200 : 503)
    .json({ success: dbUp, db: dbUp ? "connected" : "disconnected" });
});
app.use("/api/uploads", express.static(path.join(__dirname, "uploads")));
app.use("/api/users", require("./routes/UsersRoute.js"));
app.use("/api/songs", require("./routes/SongsRoute.js"));
app.use("/api/artists", require("./routes/ArtistsRoute.js"));
app.use("/api/playlist", require("./routes/PlaylistRoute.js"));
app.use("/api/utils", require("./routes/UtilsRoute.js"));
app.use("/api/chat", require("./routes/ChatsRoute.js"));

app.use("/api", (_, res) =>
  res.status(404).json({ success: false, error: "Not found" })
);
app.use(express.static(path.join(__dirname, "./client/build")));
app.get("*", (_, res) => {
  res.sendFile(path.join(__dirname, "client/build/index.html"));
});
app.use(errorHandler);

const start = async () => {
  const server = http.createServer(app);
  const socketio = chatWebsocket(server);
  let shuttingDown = false;
  await mongo.connect();

  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`${signal} received, shutting down`);
    setTimeout(() => process.exit(1), 10_000).unref(); // force exit if something hangs
    try {
      await new Promise((resolve) => socketio.close(() => resolve()));
      await mongo.disconnect();
      process.exit(0);
    } catch (err) {
      console.error("Error during shutdown:", err);
      process.exit(1);
    }
  };

  server.listen(port, () => {
    console.log(`Server is running on PORT ${port}`);
  });
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
};

start().catch((err) => {
  console.error("Failed to start the server", err);
  process.exit(1);
});
