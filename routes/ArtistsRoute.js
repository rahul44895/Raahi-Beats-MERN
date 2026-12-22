const express = require("express");
const upload = require("../middlewares/multer");
const ArtistSchema = require("../models/ArtistSchema");
const SongsSchema = require("../models/SongSchema");
const mongoose = require("mongoose");
const asyncHandler = require("../middlewares/asyncHandler");
const { badRequest, conflict, notFound } = require("../errors/AppError");
const { escapeRegex } = require("../Utils/utilities");
const { requireRole, decodeToken } = require("../middlewares/decodeToken");
const shortid = require("shortid");
const { validateQuery } = require("../validators/songs.validator");
const artistsService = require("../services/artists/artists.service");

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

// Get details of single artist
router.get(
  "/:id",
  asyncHandler(async (req, res) => {
    const { id } = req.params;

    if (!mongoose.isValidObjectId(id)) {
      throw badRequest("Artist id must be a valid object id.");
    }
    const { artist } = await artistsService.getArtist({ id });
    if (artist.length == 0) throw notFound("Artist not found");

    res.status(200).json({ success: true, artist: artist[0] });
  })
);

// Get a list of all the artists
router.get(
  "/",
  asyncHandler(async (req, res) => {
    const params = validateQuery(req.query);
    const { artists, total } = await artistsService.list({ ...params });

    res.status(200).json({ success: true, total, artists });
  })
);

module.exports = router;
