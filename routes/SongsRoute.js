const config = require("../config");
// Core Node.js modules
const fs = require("fs");

// Third-party modules
const express = require("express");
const mongoose = require("mongoose");
const JWT = require("jsonwebtoken");
const shortid = require("shortid");

// Application-specific modules
const router = express.Router();
const SongsSchema = require("../models/SongSchema");
const upload = require("../middlewares/multer");
const UserSchema = require("../models/UserSchema");
const ArtistSchema = require("../models/ArtistSchema");
const asyncHandler = require("../middlewares/asyncHandler");
const { badRequest } = require("../errors/AppError");

// Environment variables
const JWT_SECRET_KEY = config.jwt.secret;
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const getOptionalUser = async (token) => {
  if (!token) return null;
  try {
    const { userID } = JWT.verify(token, JWT_SECRET_KEY);
    return await UserSchema.findById(userID); // null if the user was deleted
  } catch (err) {
    if (err instanceof JWT.JsonWebTokenError) return null; // also covers TokenExpiredError
    throw err; // DB errors etc. still reach errorHandler
  }
};

// POST route to add a new song
router.post(
  "/add",
  upload.fields([
    { name: "coverImage", maxCount: 1 },
    { name: "filePath", maxCount: 1 },
  ]),
  asyncHandler(async (req, res) => {
    const {
      title,
      album,
      genre,
      releaseDate,
      playCount,
      likes,
      comments,
      ratings,
    } = req.body;

    // Extract file paths
    const coverImage = req.files["coverImage"]
      ? req.files["coverImage"][0].path
      : null;
    const filePath = req.files["filePath"]
      ? req.files["filePath"][0].path
      : null;

    let song = await SongsSchema.findOne({
      title: {
        $regex: `^${escapeRegex(req.body.title.trim())}$`,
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
      playCount: playCount || 0,
      likes: likes || 0,
      comments: comments || undefined,
      ratings: ratings || undefined,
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
  asyncHandler(async (req, res) => {
    const { search } = req.query;
    const page = Number(req.query.page ?? 1);
    const limit = Math.min(500, Number(req.query.limit ?? 50));

    let searchQuery = {};
    if (
      !Number.isInteger(page) ||
      !Number.isInteger(limit) ||
      page < 1 ||
      limit < 1
    ) {
      throw badRequest("Page and limit must be positive integers.");
    }
    if (search) {
      const isObjectId = mongoose.Types.ObjectId.isValid(search);
      searchQuery = {
        $or: [
          ...(isObjectId ? [{ _id: new mongoose.Types.ObjectId(search) }] : []),
          { title: { $regex: escapeRegex(search), $options: "i" } },
          { "artists.name": { $regex: escapeRegex(search), $options: "i" } },
          { album: { $regex: escapeRegex(search), $options: "i" } },
          { genre: { $regex: escapeRegex(search), $options: "i" } },
          { shortenURL: search },
        ],
      };
    }

    const [songs, total] = await Promise.all([
      SongsSchema.aggregate([
        { $match: searchQuery },
        { $sort: { title: 1, _id: 1 } },
        { $skip: (page - 1) * limit },
        { $limit: limit },
        {
          $lookup: {
            from: ArtistSchema.collection.name,
            localField: "artists._id",
            foreignField: "_id",
            pipeline: [{ $project: { name: 1, shortenURL: 1 } }],
            as: "artists",
          },
        },
      ]),
      SongsSchema.countDocuments(searchQuery),
    ]);

    const user = await getOptionalUser(req.body.userToken);
    if (user) {
      const userFavourites = user.favourites;
      for (const currSong of songs) {
        const check = userFavourites.some(
          (favourite) =>
            favourite._id.equals(currSong._id) && favourite.category === "Song"
        );
        if (check) {
          currSong.liked = true;
        }
      }
    }

    res.status(200).json({
      success: true,
      total,
      songs,
      hasMore: page * limit < total,
    });
  })
);

// GET route to fetch new release songs
router.post(
  "/get/newrelease",
  asyncHandler(async (req, res) => {
    const contentsPerPage = 10;
    const songs = await SongsSchema.find()
      .sort({ releaseDate: -1 })
      .limit(contentsPerPage);
    const total = songs.length;

    let tempArr = JSON.parse(JSON.stringify(songs));
    const user = await getOptionalUser(req.body.userToken);
    if (user) {
      const userFavourites = user.favourites;
      for (let currSong of tempArr) {
        const check = userFavourites.some(
          (favourite) =>
            favourite._id.equals(currSong._id) && favourite.category === "Song"
        );
        if (check) {
          currSong.liked = true;
        }
      }
    }
    for (const currSong of tempArr) {
      currSong.artists = await Promise.all(
        currSong.artists.map(async (currArtist) => {
          let temp = await ArtistSchema.findById(currArtist._id);
          return temp;
        })
      );
    }
    res.status(200).json({ total, songs: tempArr });
  })
);

// GET route to fetch old songs
router.post(
  "/get/oldsongs",
  asyncHandler(async (req, res) => {
    const contentsPerPage = 10;

    const dateTwentyYearsAgo = new Date();
    dateTwentyYearsAgo.setFullYear(dateTwentyYearsAgo.getFullYear() - 20);

    const songs = await SongsSchema.find({
      releaseDate: { $lte: dateTwentyYearsAgo },
    })
      .sort({ releaseDate: -1 })
      .limit(contentsPerPage);
    const total = songs.length;

    let tempArr = JSON.parse(JSON.stringify(songs));
    const user = await getOptionalUser(req.body.userToken);
    if (user) {
      const userFavourites = user.favourites;
      for (let currSong of tempArr) {
        const check = userFavourites.some(
          (favourite) =>
            favourite._id.equals(currSong._id) && favourite.category === "Song"
        );
        if (check) {
          currSong.liked = true;
        }
      }
    }
    for (const currSong of tempArr) {
      currSong.artists = await Promise.all(
        currSong.artists.map(async (currArtist) => {
          let temp = await ArtistSchema.findById(currArtist._id);
          return temp;
        })
      );
    }
    res.status(200).json({ total, songs: tempArr });
  })
);

router.delete(
  "/delete",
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
  asyncHandler(async (req, res) => {
    let user = req.body.userToken
      ? await getOptionalUser(req.body.userToken)
      : null;
    let result = {};
    let songs = await SongsSchema.aggregate([
      {
        $addFields: {
          score: {
            $add: [
              { $multiply: ["$playCount", 0.4] },
              { $multiply: ["$likes", 0.6] },
            ],
          },
        },
      },
      { $sort: { score: -1 } },
      { $limit: 10 },
    ]).sort({ title: 1 });

    let tempArr = JSON.parse(JSON.stringify(songs));
    if (user) {
      const userFavourites = user.favourites;
      for (let currSong of tempArr) {
        const check = userFavourites.some(
          (favourite) =>
            favourite._id.equals(currSong._id) && favourite.category === "Song"
        );
        if (check) {
          currSong.liked = true;
        }
      }
    }
    for (const currSong of tempArr) {
      currSong.artists = await Promise.all(
        currSong.artists.map(async (currArtist) => {
          let temp = await ArtistSchema.findById(currArtist._id);
          return temp;
        })
      );
    }
    result.songs = tempArr;

    // SONGS LIKED BY PARTICULAR USER
    if (user) {
      const userFavourites = user.favourites;

      const userLikedSongs = await SongsSchema.find({
        _id: { $in: userFavourites.map((fav) => fav._id) },
      }).sort({ title: 1 });
      let tempArr = JSON.parse(JSON.stringify(userLikedSongs));
      for (let currSong of tempArr) {
        currSong.liked = true;
      }
      for (const currSong of tempArr) {
        currSong.artists = await Promise.all(
          currSong.artists.map(async (currArtist) => {
            let temp = await ArtistSchema.findById(currArtist._id);
            return temp;
          })
        );
      }

      result.userLiked = tempArr;
    }
    res.status(200).json({
      success: true,
      message: "All liked songs are as follows.",
      data: result,
    });
  })
);

//update play count and likes of the songs and artists
router.put(
  "/update/playnlikes",
  asyncHandler(async (req, res) => {
    const { songID, user, playCount, likeCount } = req.body;
    if (!songID) {
      return res
        .status(400)
        .json({ success: false, error: "Song ID is required" });
    }

    const song = await SongsSchema.findById(songID);
    if (!song) {
      return res.status(400).json({ success: false, error: "Song not found" });
    }
    if (playCount) song.playCount += 1;
    if (likeCount && !user) {
      return res
        .status(400)
        .json({ success: false, error: "You need to login to like a song." });
    }
    for (let currArtist of song.artists) {
      const artist = await ArtistSchema.findById(currArtist._id);
      if (playCount) artist.playedCount += 1;
      if (likeCount) artist.likedCount += Number(likeCount);
      await artist.save();
    }

    if (user) {
      const token = JWT.verify(user, JWT_SECRET_KEY);
      const exisitingUser = await UserSchema.findById(token.userID);
      if (exisitingUser) {
        if (playCount) {
          exisitingUser.plays += 1;
        }
        if (likeCount === 1) {
          song.likes += Number(likeCount);
          const check = exisitingUser.favourites.some(
            (favourite) =>
              favourite._id.equals(song._id) && favourite.category === "Song"
          );

          if (!check) {
            exisitingUser.favourites.push({
              _id: song._id,
              category: "Song",
            });
          }
        } else if (likeCount === -1) {
          song.likes += Number(likeCount);
          exisitingUser.favourites = exisitingUser.favourites.filter((curr) => {
            return curr._id.toString() !== song._id.toString();
          });
        }
        await exisitingUser.save();
      }
    }
    await song.save();
    res.status(200).json({ success: true, message: "Updated successfully" });
  })
);

//update song duration
router.put(
  "/update",
  asyncHandler(async (req, res) => {
    const { _id, details } = req.body;
    if (!_id) {
      return res
        .status(400)
        .json({ success: false, error: "Song id is required." });
    }
    if (!details) {
      return res.status(400).json({
        success: false,
        error: "Song details to be updated are required.",
      });
    }
    const { duration } = details;
    const updateDetails = {};
    if (duration) updateDetails.duration = duration;

    const updatedSong = await SongsSchema.findByIdAndUpdate(
      _id,
      { $set: updateDetails },
      { new: true }
    );
    if (!updatedSong) {
      return res.status(404).json({ success: false, error: "Song not found." });
    }
    return res.status(200).json({
      success: true,
      message: "Song updated successfully.",
      song: updatedSong,
    });
  })
);

// update the artist IDs in all the songs
router.put(
  "/update/songs/artists",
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

module.exports = router;
