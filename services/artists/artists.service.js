const mongoose = require("mongoose");
const SongsSchema = require("../../models/SongSchema");
const ArtistSchema = require("../../models/ArtistSchema");
const { escapeRegex } = require("../../Utils/utilities");

class ArtistsService {
  #buildSearchFilter(search) {
    let searchQuery = {};

    if (search) {
      const isObjectId = mongoose.Types.ObjectId.isValid(search);
      searchQuery = {
        $or: [
          ...(isObjectId ? [{ _id: new mongoose.Types.ObjectId(search) }] : []),
          { name: { $regex: escapeRegex(search), $options: "i" } },
          { shortenURL: search },
        ],
      };
    }
    return searchQuery;
  }

  async list({
    page = 1,
    limit = 10,
    search,
    sort = { score: -1, name: 1, _id: -1 },
    filter = {},
  }) {
    const match = { ...this.#buildSearchFilter(search), ...filter };
    const [artists, total] = await Promise.all([
      ArtistSchema.aggregate([
        { $match: match },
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
        { $sort: sort },
        { $skip: (page - 1) * limit },
        { $limit: limit },
        {
          $project: {
            _id: 1,
            name: 1,
            avatar: 1,
          },
        },
      ]),
      ArtistSchema.countDocuments(match),
    ]);

    return { total, artists, hasMore: page * limit < total };
  }

  async getArtist({ id }) {
    const match = { _id: new mongoose.Types.ObjectId(id) };
    const artist = await ArtistSchema.aggregate([
      { $match: match },
      {
        $project: {
          _id: 1,
          name: 1,
          avatar: 1,
          songs: 1,
          playedCount: 1,
          likedCount: 1,
        },
      },
      {
        $lookup: {
          from: SongsSchema.collection.name,
          localField: "songs._id",
          foreignField: "_id",
          as: "songs",
        },
      },
    ]);

    return { artist };
  }
}

const artistsService = new ArtistsService();
module.exports = artistsService;
