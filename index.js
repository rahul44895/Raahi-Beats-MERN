const config = require("./config");
const express = require("express");
const cors = require("cors");
const path = require("path");
const cookieParser = require("cookie-parser");
const http = require("http");
const chatWebsocket = require("./websocket/chatWebsocket.js");
const mongoose = require("mongoose");
const errorHandler = require("./middlewares/errorHandler.js");

const app = express();
const server = http.createServer(app);
const PORT = config.port;

app.use(express.json());
app.use(cookieParser());
app.use(cors(config.cors));
if (config.isProdLike) {
  app.set("trust proxy", 1);
}
app.use("/api/uploads", express.static(path.join(__dirname, "uploads")));

app.use("/api/users", require("./routes/UsersRoute.js"));
app.use("/api/songs", require("./routes/SongsRoute.js"));
app.use("/api/artists", require("./routes/ArtistsRoute.js"));
app.use("/api/playlist", require("./routes/PlaylistRoute.js"));
app.use("/api/utils", require("./routes/UtilsRoute.js"));
app.use("/api/chat", require("./routes/ChatsRoute.js"));

const socketio = chatWebsocket(server);

app.use("/api", (req, res) =>
  res.status(404).json({ success: false, error: "Not found" })
);
app.use(express.static(path.join(__dirname, "./client/build")));
app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "client/build/index.html"));
});
app.use(errorHandler);

const shutdown = (signal) => {
  console.log(`${signal} received, shutting down`);
  socketio.close(async () => {
    await mongoose.connection.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref(); // force exit if something hangs
};

const start = async () => {
  await mongoose.connect(config.db.uri, { dbName: config.db.name });
  console.log("MongoDB is connected");

  server.listen(PORT, () => {
    console.log(`Server is running on PORT ${PORT}`);
  });
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
};

start().catch((err) => {
  console.error("Failed to start the server", err);
  process.exit(1);
});
