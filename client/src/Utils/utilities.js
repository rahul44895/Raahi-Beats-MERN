const handleOnClickLikeUnlikeUpdate = async ({
  liked,
  setLiked,
  updateLikeAndUnlike,
  song,
}) => {
  const next = !liked;
  setLiked(next);
  const ok = await updateLikeAndUnlike({
    songID: song._id,
    like: next,
  });
  if (!ok) {
    setLiked(!next);
  }
};

export { handleOnClickLikeUnlikeUpdate };
