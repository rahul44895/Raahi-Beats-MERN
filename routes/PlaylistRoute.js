const config = require("../config");
const express = require("express");
const Playlist = require("../models/PlaylistSchema");
const UserSchema = require("../models/UserSchema");
const Song = require("../models/SongSchema");
const decodeToken = require("../middlewares/decodeToken");
const router = express.Router();
const JWT = require("jsonwebtoken");
const asyncHandler = require("../middlewares/asyncHandler");
const { notFound, badRequest } = require("../errors/AppError");
const JWT_SECRET_KEY = config.jwt.secret;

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

router.post(
  "/add",
  decodeToken,
  asyncHandler(async (req, res) => {
    const { name, description, public: isPublic } = req.body;
    const requiredFields = { name, description };

    // Check if all required fields are present
    for (let [key, value] of Object.entries(requiredFields)) {
      if (!value) {
        return res.status(400).json({
          success: false,
          error: `${key} is required`,
        });
      }
    }

    const newPlaylist = new Playlist({
      name,
      description,
      public: isPublic,
      user: req.user,
    });
    await newPlaylist.save();

    res.status(200).json({
      success: true,
      message: "Playlist created successfully",
      playlist: newPlaylist,
    });
  })
);

router.post(
  "/get/private",
  decodeToken,
  asyncHandler(async (req, res) => {
    const user = await UserSchema.findById(req.user);
    const query = { user: req.user };
    if (req.body._id) query._id = req.body._id;
    let playlist = await Playlist.find(query);
    if (req.body._id && playlist.length === 0)
      throw notFound("Playlist not found");

    let tempPlaylist = JSON.parse(JSON.stringify(playlist));
    if (req.body._id) {
      tempPlaylist[0].songs = (
        await Promise.all(
          tempPlaylist[0].songs.map(async (currSong) => {
            let song = await Song.findById(currSong._id).lean();
            if (!song) return null;
            const userFavourites = user?.favourites || [];

            const check = userFavourites.some(
              (favourite) =>
                favourite._id.equals(song._id) && favourite.category === "Song"
            );
            if (check) {
              song.liked = true;
            }
            return song;
          })
        )
      ).filter(Boolean);
    }
    const total = tempPlaylist.length;
    res.status(200).json({ success: true, total, playlist: tempPlaylist });
  })
);

router.post(
  "/get/public",
  asyncHandler(async (req, res) => {
    const query = { public: true };
    if (req.body._id) query._id = req.body._id;
    let playlist = await Playlist.find(query);
    if (req.body._id && playlist.length === 0) {
      throw notFound("Playlist not found.");
    }
    let tempPlaylist = JSON.parse(JSON.stringify(playlist));

    if (req.body._id) {
      const user = await getOptionalUser(req.body.userToken);
      tempPlaylist[0].songs = (
        await Promise.all(
          tempPlaylist[0].songs.map(async (currSong) => {
            let song = await Song.findById(currSong._id).lean();
            if (!song) return null;
            if (user) {
              const userFavourites = user.favourites;

              const check = userFavourites.some(
                (favourite) =>
                  favourite._id.equals(song._id) &&
                  favourite.category === "Song"
              );
              if (check) {
                song.liked = true;
              }
            }

            return song;
          })
        )
      ).filter(Boolean);
    }
    const total = tempPlaylist.length;
    res.status(200).json({ success: true, total, playlist: tempPlaylist });
  })
);

router.put(
  "/update",
  decodeToken,
  asyncHandler(async (req, res) => {
    let playlist = await Playlist.findOne({
      _id: req.body._id,
      user: req.user,
    });
    if (!playlist) {
      throw notFound("Playlist not found");
    }

    // Destructure the fields you want to update from req.body
    const {
      name,
      description,
      public: isPublic,
      playedCount,
      likes,
      songs,
    } = req.body;

    // Update the fields only if they exist in req.body
    if (name) playlist.name = name;
    if (description) playlist.description = description;
    if (isPublic !== undefined) playlist.public = isPublic; // Allow setting to false
    if (playedCount) {
      if (playedCount > playlist.playedCount)
        playlist.playedCount = playedCount;
      else {
        throw badRequest("Given Playlist count is less than the actual one.");
      }
    }
    if (likes) playlist.likes = likes;
    if (songs && Array.isArray(songs)) {
      if (!req.body.playlistSongOrder) {
        let duplicates = [];
        songs.forEach((e) => {
          const songExists = playlist.songs.some((s) => s._id.equals(e._id));
          if (!songExists) {
            playlist.songs.push(e);
          } else {
            duplicates.push(e._id);
          }
        });

        if (duplicates.length > 0) {
          return res.status(409).json({
            message: "Some songs are already added in the playlist.",
          });
        }
      } else playlist.songs = songs;
    }

    // Update the lastUpdated timestamp
    playlist.lastUpdated = Date.now();

    // Save the updated playlist
    const updatedPlaylist = await playlist.save();

    res.status(200).json({
      message: "Playlist updated successfully",
      playlist: updatedPlaylist,
    });
  })
);

router.delete(
  "/update/song",
  decodeToken,
  asyncHandler(async (req, res) => {
    const { playlistID, songID } = req.body;
    let playlist = await Playlist.findOne({ _id: playlistID, user: req.user });
    if (!playlist) {
      throw notFound("Playlist not found");
    }

    let tempSongs = playlist.songs.filter(
      (curr) => curr._id.toString() !== songID
    );

    playlist.songs = tempSongs;
    await playlist.save();

    res.status(200).json({
      success: true,
      message: "Song successfully deleted from the playlist.",
    });
  })
);

router.delete(
  "/delete",
  decodeToken,
  asyncHandler(async (req, res) => {
    const { _id } = req.body;

    let deletedPlaylist = await Playlist.findOneAndDelete({
      _id,
      user: req.user,
    });
    if (!deletedPlaylist) throw notFound("Playlist not found");
    return res.status(200).json({
      success: true,
      message: "Playlist has been successfully deleted",
      deletedPlaylist,
    });
  })
);

module.exports = router;
