const { badRequest } = require("../errors/AppError");

const validateQuery = (params) => {
  let { page, limit } = params;
  page = Number(page ?? 1);
  limit = Math.min(500, Number(limit ?? 50));
  if (
    !Number.isInteger(page) ||
    !Number.isInteger(limit) ||
    page < 1 ||
    limit < 1
  ) {
    throw badRequest("Page and limit must be positive integers.");
  }

  if (params.search !== undefined && typeof params.search !== "string") {
    throw badRequest("search must be a single string.");
  }

  return { ...params, page, limit };
};

module.exports = { validateQuery };
