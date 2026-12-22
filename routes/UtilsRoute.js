const express = require("express");
const router = express.Router();
const SongSchema = require("../models/SongSchema");
const asyncHandler = require("../middlewares/asyncHandler");
const { badRequest, notFound } = require("../errors/AppError");
const mongoose = require("mongoose");

router.post(
  "/share-link",
  asyncHandler(async (req, res) => {
    const { songID } = req.body;

    if (!mongoose.isValidObjectId(songID)) {
      throw badRequest("Song id must be a valid object id.");
    }
    const song = await SongSchema.exists({ _id: songID });
    if (!song) {
      throw notFound("Song not found.");
    }

    res.status(200).json({
      success: true,
      message: "Shareable link created successfully",
      songURL: `song/${songID}`,
    });
  })
);

module.exports = router;
