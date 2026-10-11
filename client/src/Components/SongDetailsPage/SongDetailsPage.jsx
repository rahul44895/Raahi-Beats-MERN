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

  const { fetchSongs } = useContext(SongContext);
  const { play, playbtnAddToQueue, currSong } = useContext(AudioContext);

  const { songName, songID } = useParams();
  const host = process.env.REACT_APP_HOST;

  const [song, setSong] = useState(null);
  const [songAlbum, setSongAlbum] = useState(null);

  const handleFetching = async () => {
    if (songName && songID) {
      const response = await fetchSongs(`${songName}/${songID}`);
      setSong(response[0]);
      if (response[0].album) {
        const responseAlbum = await fetchSongs(response[0].album);
        setSongAlbum(responseAlbum);
      }
    }
  };

  useEffect(() => {
    handleFetching();
    // eslint-disable-next-line
  }, [songID]);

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
                          to={`/artists/${currArtist.shortenURL}`}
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
                {/* <table className="artistPageTable">
                  <tbody>
                    {songAlbum.map((ele, index) => {
                      return (
                        <tr className="artistPageTableRow" key={ele._id}>
                          <td
                            className="artistPageTableCell"
                            style={{ flex: 1 }}
                          >
                            {index + 1}.
                          </td>
                          <td className="artistPageSongDetails">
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
                              <img
                                src={`${host}/${ele.coverImage}`}
                                className="artistPageSongCoverImage"
                                alt={ele.title}
                              />
                            </div>
                            <p>{ele.title}</p>
                          </td>
                          <td className="artistPageTableCell">
                            {ele.artists &&
                              ele.artists.map((currArtist, currArtistIndex) => {
                                return (
                                  <Link
                                    to={`/artists/${currArtist.shortenURL}`}
                                    key={currArtist._id}
                                  >
                                    {currArtist.name}
                                    {currArtistIndex !== ele.artists.length - 1
                                      ? ", "
                                      : ""}
                                  </Link>
                                );
                              })}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table> */}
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
                            <Link to={`/song/${ele.shortenURL}`}>
                              <p>{ele.title}</p>
                            </Link>
                          </div>
                          <div className="artistPage-artistList">
                            {ele.artists &&
                              ele.artists.map((currArtist, currArtistIndex) => {
                                return (
                                  <Link
                                    to={`/artists/${currArtist.shortenURL}`}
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
