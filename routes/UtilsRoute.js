const express = require("express");
const router = express.Router();
const shortid = require("shortid");
const SongSchema = require("../models/SongSchema");
const asyncHandler = require("../middlewares/asyncHandler");
const { badRequest, notFound } = require("../errors/AppError");

router.post(
  "/share-link",
  asyncHandler(async (req, res) => {
    const { songID } = req.body;
    if (!songID) {
      throw badRequest("Song ID is required to generate the shareable URL");
    }
    const song = await SongSchema.findById(songID);
    if (!song) {
      throw notFound("Song not found.");
    }
    if (!song.shortenURL) {
      const uniqueID = shortid.generate();
      song.shortenURL = `${song.title.replace(
        /[^a-zA-Z0-9]/g,
        "-"
      )}/${uniqueID}`;
      await song.save();
    }

    res.status(200).json({
      success: true,
      message: "Shareable link created successfully",
      songURL: `song/${song.shortenURL}`,
    });
  })
);

module.exports = router;
