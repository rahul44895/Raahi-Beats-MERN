const express = require("express");
const upload = require("../middlewares/multer");
const ArtistSchema = require("../models/ArtistSchema");
const SongsSchema = require("../models/SongSchema");
const mongoose = require("mongoose");
const asyncHandler = require("../middlewares/asyncHandler");
const { badRequest, conflict } = require("../errors/AppError");
const { escapeRegex } = require("../Utils/utilities");
const { requireRole, decodeToken } = require("../middlewares/decodeToken");
const shortid = require("shortid");

const router = express.Router();

//POST - Add Artists
router.post(
  "/add",
  decodeToken,
  requireRole("admin"),
  upload.fields([{ name: "artistImage", maxCount: 1 }]),
  asyncHandler(async (req, res) => {
    const title = req.body.title?.trim();
    const image = req.files?.artistImage?.[0];

    if (!image || !title) {
      throw badRequest("Artist name and image are required.");
    }
    const nameMatch = `^${escapeRegex(title)}$`;
    let artist = await ArtistSchema.findOne({
      name: { $regex: nameMatch, $options: "i" },
    });
    if (artist) {
      throw conflict("Artist already exists.");
    }
    const uniqueID = shortid.generate();
    const shortenURL = `${title
      .trim()
      .replace(/[^a-zA-Z0-9]/g, "-")}/${uniqueID}`;
    artist = new ArtistSchema({
      name: title,
      avatar: image.path,
      songs: [],
      shortenURL,
    });
    await artist.save();

    await SongsSchema.updateMany(
      { "artists.name": { $regex: nameMatch, $options: "i" } },
      { $set: { "artists.$[a]._id": artist._id } },
      {
        arrayFilters: [{ "a.name": { $regex: nameMatch, $options: "i" } }],
      }
    );

    const songsByThisArtist = await SongsSchema.find(
      { "artists.name": { $regex: nameMatch, $options: "i" } },
      { _id: 1 }
    ).lean();
    artist.songs = songsByThisArtist.map((s) => ({ _id: s._id }));
    await artist.save();

    res
      .status(201)
      .json({ success: true, message: "Artist saved successfully", artist });
  })
);

// POST - Get Artists
router.post(
  "/",
  asyncHandler(async (req, res) => {
    let artists;
    let total;
    const search = req.query.search;
    if (search) {
      let searchQuery = {};
      const isObjectId = mongoose.Types.ObjectId.isValid(search);
      searchQuery = {
        $or: [
          ...(isObjectId ? [{ _id: search }] : []),
          { name: { $regex: escapeRegex(search), $options: "i" } },
          { shortenURL: search },
        ],
      };
      artists = await ArtistSchema.find({ ...searchQuery });
      total = await ArtistSchema.countDocuments({ ...searchQuery });
    } else {
      let countOfArtists = Number(req.body.countOfArtists || 0);
      artists = ArtistSchema.aggregate([
        {
          $addFields: {
            score: {
              $add: [
                { $multiply: ["$likedCount", 0.5] },
                { $multiply: ["$playedCount", 0.5] },
              ],
            },
          },
        },
        { $sort: { score: -1 } },
      ]);

      if (countOfArtists > 0) {
        artists.limit(countOfArtists);
      }

      artists = artists.sort({ name: 1 });
      artists = await artists.exec();
      total = artists.length;
    }

    let tempArtists = JSON.parse(JSON.stringify(artists));

    if (artists && artists.length == 1) {
      tempArtists = JSON.parse(JSON.stringify(artists[0]));

      tempArtists.songs = await Promise.all(
        tempArtists.songs.map(async (currSong) => {
          const song = await SongsSchema.findById(currSong._id);
          if (song) {
            song.artists = await Promise.all(
              song.artists.map(async (currArtist) => {
                const temp = await ArtistSchema.findById(currArtist._id);
                return temp || null; // Return null if not found
              })
            );
            return song;
          }
          return null; // Return null if song not found
        })
      ).then((songs) => songs.filter((song) => song)); // Filter out nulls

      tempArtists.songs.sort((a, b) => {
        if (a.title) return a.title.localeCompare(b.title);
      });
    } else {
      for (const currArtist in tempArtists) {
        tempArtists[currArtist].songs = [];
      }
    }

    res.status(200).json({ success: true, total, artists: tempArtists });
  })
);

module.exports = router;
