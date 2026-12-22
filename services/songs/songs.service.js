const mongoose = require("mongoose");
const SongsSchema = require("../../models/SongSchema");
const ArtistSchema = require("../../models/ArtistSchema");
const { escapeRegex } = require("../../Utils/utilities");
const { badRequest, notFound } = require("../../errors/AppError");
const UserSchema = require("../../models/UserSchema");
const Play = require("../../models/PlaySchema");

class SongsService {
  #buildSearchFilter(search) {
    let searchQuery = {};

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
    return searchQuery;
  }

  markLiked(songs, user) {
    if (user) {
      const likedIds = new Set(
        user.favourites
          .filter((f) => f.category === "Song")
          .map((f) => String(f._id))
      );
      for (const song of songs) {
        if (likedIds.has(String(song._id))) song.liked = true;
      }
    }
    return songs;
  }
  async list({
    user,
    page = 1,
    limit = 10,
    search,
    sort = { title: 1, _id: -1 },
    filter = {},
  }) {
    const match = { ...this.#buildSearchFilter(search), ...filter };
    const [songs, total] = await Promise.all([
      SongsSchema.aggregate([
        { $match: match },
        { $sort: sort },
        { $skip: (page - 1) * limit },
        { $limit: limit },
        {
          $project: {
            title: 1,
            artists: 1,
            album: 1,
            releaseDate: 1,
            duration: 1,
            filePath: 1,
            coverImage: 1,
            playCount: 1,
          },
        },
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
      SongsSchema.countDocuments(match),
    ]);

    this.markLiked(songs, user);
    return { total, songs, hasMore: page * limit < total };
  }
  async getSong({ id }) {
    const filter = {};
    if (id) filter._id = new mongoose.Types.ObjectId(id);
    const { songs } = await this.list({
      limit: 1,
      filter,
    });
    if (!songs.length) throw notFound("Song not found.");

    return { song: songs[0] };
  }

  async popular({ user }) {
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
      { $sort: { score: -1, _id: -1 } },
      { $limit: 10 },
      {
        $project: {
          title: 1,
          artists: 1,
          album: 1,
          releaseDate: 1,
          duration: 1,
          filePath: 1,
          coverImage: 1,
          shortenURL: 1,
          playCount: 1,
        },
      },
      {
        $lookup: {
          from: ArtistSchema.collection.name,
          localField: "artists._id",
          foreignField: "_id",
          pipeline: [{ $project: { name: 1, shortenURL: 1 } }],
          as: "artists",
        },
      },
      { $sort: { title: 1, _id: -1 } },
    ]);

    return this.markLiked(songs, user);
  }

  async likedByUser({ user }) {
    if (!user) throw badRequest("User details are required.");
    const userFavourites = user.favourites
      .filter((f) => f.category === "Song")
      .map((f) => f._id);

    const { songs } = await this.list({
      user,
      limit: 500,
      filter: {
        _id: { $in: userFavourites },
      },
    });

    return songs;
  }

  async handleLikeAndUnlike({ id, userId, action }) {
    const ALLOWED_ACTION_TYPES = ["like", "unlike"];
    if (!ALLOWED_ACTION_TYPES.includes(action))
      throw badRequest(
        "Allowed action types: " + ALLOWED_ACTION_TYPES.join(", ")
      );
    const like = action === "like";
    const song = await SongsSchema.findById(id, { artists: 1 }).lean();
    if (!song) {
      throw notFound("Song not found.");
    }

    const { modifiedCount: isUserFavUpdated } = await UserSchema.updateOne(
      {
        _id: userId,
        "favourites._id": like ? { $ne: id } : id,
      },

      like
        ? {
            $push: {
              favourites: { _id: id, category: "Song" },
            },
          }
        : {
            $pull: {
              favourites: { _id: id, category: "Song" },
            },
          }
    );

    if (isUserFavUpdated === 1) {
      await Promise.all([
        SongsSchema.updateOne(
          { _id: id, ...(like ? {} : { likes: { $gt: 0 } }) },
          {
            $inc: { likes: like ? 1 : -1 },
          }
        ),

        ArtistSchema.updateMany(
          {
            _id: { $in: song.artists.map((e) => e._id) },
            ...(like ? {} : { likedCount: { $gt: 0 } }),
          },
          {
            $inc: { likedCount: like ? 1 : -1 },
          }
        ),
      ]);
    }
  }

  async recordPlay({ id, user, listener }) {
    const song = await SongsSchema.findById(id, { artists: 1 }).lean();
    if (!song) throw notFound("Song not found");
    try {
      await Play.create({ song: id, listener });
    } catch (err) {
      if (err.code === 11000) return;
      throw err;
    }

    const artistIds = song.artists.map((artist) => artist._id);
    await Promise.all([
      SongsSchema.updateOne({ _id: id }, { $inc: { playCount: 1 } }),
      ArtistSchema.updateMany(
        { _id: { $in: artistIds } },
        { $inc: { playedCount: 1 } }
      ),
      user &&
        UserSchema.updateOne(
          { _id: user._id },
          {
            $inc: { plays: 1 },
          }
        ),
    ]);
  }
}

const songsService = new SongsService();
module.exports = songsService;
