import React, { useContext, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { SongContext } from "../../Context/Songs/SongState";
import { AudioContext } from "../../Context/Audio/AudioState";
import { IoIosPlayCircle } from "react-icons/io";
import PlayingBarGif from "../../assets/images/miscellaneous/playingBarGif.gif";
import noArtistImage from "../../assets/images/miscellaneous/no-artist-image.jpg";
import useNavbarHeight from "../../hooks/useNavbarHeight";
import { LazyLoadImage } from "react-lazy-load-image-component";
import "react-lazy-load-image-component/src/effects/blur.css";
// This page reuses the artist page's and queue's classes. Since routes are lazy-loaded,
// that CSS only ships with their chunks, so it has to be imported here explicitly.
import "../Artists/ParticularPageStyle.css";
import "../Queue/QueueStyle.css";

const LAZY_IMAGE_WRAPPER_PROPS = { style: { transitionDelay: "0.5s" } };

export default function SongDetailsPage() {
  const navbarHeight = useNavbarHeight();

  const { fetchSongs, getSongById } = useContext(SongContext);
  const { play, playbtnAddToQueue, currSong } = useContext(AudioContext);

  const { id } = useParams();
  const host = process.env.REACT_APP_HOST;

  const [song, setSong] = useState(null);
  const [songAlbum, setSongAlbum] = useState(null);

  const handleFetching = async () => {
    if (id) {
      const response = await getSongById(id);

      setSong(response);

      if (response?.album && response?.album?.trim().length) {
        const responseAlbum = await fetchSongs(response.album);
        setSongAlbum(responseAlbum);
      }
    }
  };

  useEffect(() => {
    handleFetching();
    // eslint-disable-next-line
  }, [id]);

  return (
    <>
      <div className="homeContainer">
        <div style={{ height: `${navbarHeight}px` }}></div>

        {song ? (
          <div style={{ padding: "1em", width: "80%", margin: "auto" }}>
            <div className="artistPageHeaderContainer">
              <div className="artistPageImageContainer">
                <LazyLoadImage
                  src={
                    song.coverImage !== "undefined"
                      ? `${host}/${song.coverImage}`
                      : noArtistImage
                  }
                  className="artistImage"
                  alt="song"
                  effect="blur"
                  wrapperProps={LAZY_IMAGE_WRAPPER_PROPS}
                />
              </div>
              <div>
                <h1>{song.title}</h1>
                <p>
                  {song.album} by{" "}
                  {song.artists &&
                    song.artists.map((currArtist, currArtistIndex) => {
                      return (
                        <Link
                          to={`/artists/${currArtist._id}`}
                          key={currArtist._id}
                        >
                          {currArtist.name}
                          {currArtistIndex !== song.artists.length - 1
                            ? ", "
                            : ""}
                        </Link>
                      );
                    })}
                </p>
                <p>Plays: {song.playCount}</p>
                <div className="artistActions">
                  <button
                    className="btn artistActionButton"
                    onClick={() => {
                      if (!currSong || song._id !== currSong._id) {
                        play(song);
                        playbtnAddToQueue(song);
                      }
                    }}
                  >
                    Play
                  </button>
                  <button className="btn artistActionButton">Like</button>
                </div>
              </div>
            </div>
            {songAlbum && (
              <div>
                <h1>More Like This</h1>
                <div className="artistPage-row-container">
                  {songAlbum.map((ele, index) => {
                    return (
                      <div key={index} className="artistPage-row">
                        <div className="artistPage-index">{index + 1}.</div>
                        <div
                          className="artistPageSongCoverImageContainer"
                          onClick={() => {
                            if (!currSong || ele._id !== currSong._id) {
                              play(ele);
                              playbtnAddToQueue(ele);
                            }
                          }}
                        >
                          {currSong && ele._id === currSong._id ? (
                            <>
                              <img
                                src={PlayingBarGif}
                                className="queue-playing-image"
                                alt="play button"
                              />
                            </>
                          ) : (
                            <span className="artistPageSongCoverPlayIcon">
                              <IoIosPlayCircle />
                            </span>
                          )}
                          <LazyLoadImage
                            src={`${host}/${ele.coverImage}`}
                            className="artistPageSongCoverImage"
                            alt={ele.title}
                            effect="blur"
                            wrapperProps={LAZY_IMAGE_WRAPPER_PROPS}
                          />
                        </div>
                        <div className="artistPage-infoContainer">
                          <div className="artistPage-title">
                            <Link to={`/song/${ele._id}`}>
                              <p>{ele.title}</p>
                            </Link>
                          </div>
                          <div className="artistPage-artistList">
                            {ele.artists &&
                              ele.artists.map((currArtist, currArtistIndex) => {
                                return (
                                  <Link
                                    to={`/artists/${currArtist._id}`}
                                    key={currArtist._id}
                                  >
                                    {currArtist.name}
                                    {currArtistIndex !== ele.artists.length - 1
                                      ? ", "
                                      : ""}
                                  </Link>
                                );
                              })}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        ) : (
          <p>Loading...</p>
        )}
      </div>
    </>
  );
}
