const mongoose = require("mongoose");

const PlaySchema = new mongoose.Schema({
  song: {
    type: mongoose.Types.ObjectId,
    ref: "Song",
    required: true,
  },

  listener: { type: String, required: true },

  createdAt: { type: Date, default: Date.now, expires: 1800 },
});

PlaySchema.index({ song: 1, listener: 1 }, { unique: true });

const Play = mongoose.model("Play", PlaySchema);

module.exports = Play;
