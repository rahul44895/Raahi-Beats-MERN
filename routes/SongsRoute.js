// Core Node.js modules
const fs = require("fs");

// Third-party modules
const express = require("express");
const shortid = require("shortid");
const mongoose = require("mongoose");

// Application-specific modules
const router = express.Router();
const SongsSchema = require("../models/SongSchema");
const upload = require("../middlewares/multer");
const ArtistSchema = require("../models/ArtistSchema");
const asyncHandler = require("../middlewares/asyncHandler");
const { badRequest } = require("../errors/AppError");
const { escapeRegex } = require("../Utils/utilities");
const {
  optionalAuth,
  decodeToken,
  requireRole,
} = require("../middlewares/decodeToken");
const songsService = require("../services/songs/songs.service");
const { validateQuery } = require("../validators/songs.validator");

// POST route to add a new song
router.post(
  "/add",
  decodeToken,
  requireRole("admin"),
  upload.fields([
    { name: "coverImage", maxCount: 1 },
    { name: "filePath", maxCount: 1 },
  ]),
  asyncHandler(async (req, res) => {
    const { title, album, genre, releaseDate } = req.body;

    const coverImage = req.files?.["coverImage"]?.[0]?.path ?? null;
    // Extract file paths
    const filePath = req.files?.["filePath"]?.[0]?.path ?? null;
    if (!title?.trim()) throw badRequest("Title is required.");
    if (!coverImage) throw badRequest("Cover image is required.");
    if (!filePath) throw badRequest("An audio file is required.");

    let song = await SongsSchema.findOne({
      title: {
        $regex: `^${escapeRegex(title.trim())}$`,
        $options: "i",
      },
    });

    if (song) throw badRequest("Song already found in the database.");
    // Create a new Song document
    let artists = req.body.artists || undefined;
    const uniqueID = shortid.generate();
    const shortenURL = `${title
      .trim()
      .replace(/[^a-zA-Z0-9]/g, "-")}/${uniqueID}`;

    const newSong = new SongsSchema({
      title: title.trim(),
      artists: artists,
      album,
      genre,
      releaseDate: new Date(releaseDate),
      filePath,
      coverImage,
      // playCount: playCount || 0,
      // likes: likes || 0,
      // comments: comments || undefined,
      // ratings: ratings || undefined,
      shortenURL,
    });

    // Save the new song to the database
    let tempArtistArr = [];
    if (artists) {
      for (const key in artists) {
        const currArtist = artists[key];
        let artist = await ArtistSchema.findOne({
          name: currArtist.name.trim(),
        });
        if (artist) {
          let songsArr = JSON.parse(JSON.stringify(artist.songs));
          songsArr.push({ _id: newSong._id.toString() });
          artist.songs = songsArr;
        } else {
          const artistuniqueID = shortid.generate();
          let artistshortenURL = `${currArtist.name
            .trim()
            .replace(/[^a-zA-Z0-9]/g, "-")}/${artistuniqueID}`;
          artist = new ArtistSchema({
            name: currArtist.name.trim(),
            avatar: "undefined",
            shortenURL: artistshortenURL,
            songs: [{ _id: newSong._id.toString() }],
          });
        }
        await artist.save();
        tempArtistArr.push({ _id: artist._id, name: artist.name });
      }
    }
    newSong.artists = tempArtistArr;
    await newSong.save();
    res.status(201).json({
      message: "Song added successfully",
      song: newSong,
    });
  })
);

// POST route to fetch all songs

router.post(
  "/",
  optionalAuth,
  asyncHandler(async (req, res) => {
    const params = validateQuery(req.query);
    const user = req.optionalUser;

    const result = await songsService.list({
      user,
      ...params,
    });

    return res.status(200).json({
      success: true,
      ...result,
    });
  })
);

// GET route to fetch new release songs
router.post(
  "/get/newrelease",
  optionalAuth,
  asyncHandler(async (req, res) => {
    const params = { limit: 10 };
    const user = req.optionalUser;

    const result = await songsService.list({
      user,
      ...params,
      sort: { releaseDate: -1, _id: -1 },
    });

    return res.status(200).json({
      success: true,
      ...result,
    });
  })
);

// GET route to fetch old songs
router.post(
  "/get/oldsongs",
  optionalAuth,
  asyncHandler(async (req, res) => {
    const dateTwentyYearsAgo = new Date();
    dateTwentyYearsAgo.setFullYear(dateTwentyYearsAgo.getFullYear() - 20);

    const params = { limit: 10 };
    const user = req.optionalUser;

    const result = await songsService.list({
      user,
      ...params,
      sort: { releaseDate: -1, _id: -1 },
      filter: { releaseDate: { $lte: dateTwentyYearsAgo } },
    });

    return res.status(200).json({
      success: true,
      ...result,
    });
  })
);

router.delete(
  "/delete",
  decodeToken,
  requireRole("admin"),
  asyncHandler(async (req, res) => {
    const { _id } = req.body;
    if (!_id) {
      return res.status(400).json({
        success: false,
        message: "Please, provide the ID of the song to be deleted.",
      });
    }

    let song = await SongsSchema.findByIdAndDelete(_id);

    if (!song) {
      return res
        .status(404)
        .json({ success: false, message: "Song not found." });
    }
    const lastBackslashIndex = song.filePath.lastIndexOf("\\");
    let songPath = song.filePath.slice(0, lastBackslashIndex);

    if (fs.existsSync(songPath)) {
      fs.rm(songPath, { recursive: true, force: true }, (err) => {
        if (err) {
          console.error(`Error removing directory: ${err.message}`);
        } else {
          console.log(`Directory ${songPath} successfully removed.`);
        }
      });
    }

    res.status(200).json({
      success: true,
      message: "Song deleted successfully",
      deletedSong: song,
    });
  })
);

router.post(
  "/likedSongs",
  optionalAuth,
  asyncHandler(async (req, res) => {
    const user = req.optionalUser;
    const result = {};
    const songsLikedOverTheSite = await songsService.popular({
      user,
    });

    result.songs = songsLikedOverTheSite;

    // SONGS LIKED BY PARTICULAR USER
    if (user) {
      const likedSongs = await songsService.likedByUser({
        user,
      });
      result.userLiked = likedSongs;
    }
    res.status(200).json({
      success: true,
      message: "All liked songs are as follows.",
      data: result,
    });
  })
);

// update the artist IDs in all the songs
router.put(
  "/update/songs/artists",
  decodeToken,
  requireRole("admin"),
  asyncHandler(async (req, res) => {
    let songs = await SongsSchema.find();
    let artistNotInDataBase = [];
    for (const currSong of songs) {
      currSong.artists = await Promise.all(
        currSong.artists.map(async (currArtist) => {
          const artist = await ArtistSchema.findOne({
            name: currArtist.name.trim(),
          });
          if (!artist) {
            artistNotInDataBase.push(currArtist.name.trim());
            let newArtist = await ArtistSchema({
              name: currArtist.name.trim(),
              avatar: "undefined",
              songs: [{ _id: currSong._id }],
            });
            await newArtist.save();
            return { ...currArtist, _id: newArtist._id };
          } else {
            return { ...currArtist, _id: artist._id };
          }
        })
      );
      await currSong.save();
    }

    res.json({ total: artistNotInDataBase.length, artistNotInDataBase });
  })
);

// Like a song (login required). Idempotent: liking an already-liked song changes
// nothing, and the like counters are only incremented when the like is new.
router.put(
  "/:id/like",
  decodeToken,
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    const userId = req.user;

    if (!mongoose.isValidObjectId(id)) {
      throw badRequest("Song id must be a valid object id.");
    }

    await songsService.handleLikeAndUnlike({ id, userId, action: "like" });

    return res.status(204).end();
  })
);

// Unlike a song (login required). Idempotent: unliking a song that isn't liked
// changes nothing, and the like counters never go below zero.
router.delete(
  "/:id/like",
  decodeToken,
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    const userId = req.user;

    if (!mongoose.isValidObjectId(id)) {
      throw badRequest("Song id must be a valid object id.");
    }
    await songsService.handleLikeAndUnlike({ id, userId, action: "unlike" });

    return res.status(204).end();
  })
);

// Record one play. The client calls this after ~30 s of actual listening. Each
// listener (user id, or IP when logged out) is counted once per song per 30 min.
router.post(
  "/:id/plays",
  optionalAuth,
  asyncHandler(async (req, res) => {
    const listener = req.optionalUser ? String(req.optionalUser?._id) : req.ip;
    const { id } = req.params;
    const user = req.optionalUser;

    if (!mongoose.isValidObjectId(id)) {
      throw badRequest("Song id must be a valid object id.");
    }

    await songsService.recordPlay({ id, user, listener });

    return res.status(204).end();
  })
);
module.exports = router;
