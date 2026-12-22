const mongoose = require("mongoose");
const { db } = require("../../config");

class MongoDatabase {
  #uri;
  #name;
  #connected = false;
  #closing = false;
  static #token = Symbol("#3384u48fuhasi44dede#deded");
  static #instance = null;

  constructor({ uri, name, token }) {
    if (token !== MongoDatabase.#token) {
      throw new Error("Use MongoDatabase.getInstance() instead of new");
    }
    if (!uri || !name) {
      throw new Error("Database uri and name are required.");
    }

    mongoose.connection.on("error", (err) =>
      console.error("MongoDB error:", err)
    );
    mongoose.connection.on("disconnected", () => {
      if (this.#connected && !this.#closing) {
        console.warn("MongoDB disconnected");
      }
    });
    mongoose.connection.on("reconnected", () =>
      console.log("MongoDB reconnected")
    );

    this.#uri = uri;
    this.#name = name;
  }

  static getInstance({ uri, name }) {
    if (!MongoDatabase.#instance) {
      MongoDatabase.#instance = new MongoDatabase({
        uri,
        name,
        token: MongoDatabase.#token,
      });
    }
    return MongoDatabase.#instance;
  }
  isConnected() {
    return mongoose.connection.readyState === 1;
  }

  async connect() {
    const isTransient = (err) =>
      [
        "MongoNetworkError",
        "MongooseServerSelectionError",
        "MongoServerSelectionError",
      ].includes(err.name);
    for (let attempt = 1; ; attempt++) {
      try {
        await mongoose.connect(this.#uri, {
          dbName: this.#name,
          serverSelectionTimeoutMS: 10000,
        });
        this.#connected = true;
        console.log("MongoDB is connected");
        return;
      } catch (err) {
        if (attempt >= db.maxAttempts || !isTransient(err)) {
          throw err;
        }
        await mongoose.disconnect().catch(() => {});
        const delay =
          Math.random() * Math.min(db.capMs, db.baseMs * 2 ** attempt);
        console.warn(
          `MongoDB connect failed (${err.name}), attempt ${attempt}/${db.maxAttempts}, retrying in ${Math.round(delay)} ms`
        );
        await new Promise((r) => setTimeout(r, delay));
      }
    }
  }

  async disconnect() {
    this.#closing = true;
    await mongoose.connection.close();
  }
}

const mongo = MongoDatabase.getInstance({
  uri: db.uri,
  name: db.name,
});
module.exports = mongo;
