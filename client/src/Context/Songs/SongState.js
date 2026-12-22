import {
  createContext,
  useCallback,
  useContext,
  useRef,
  useState,
} from "react";
import { AlertContext } from "../Alert/AlertState";
import Cookies from "js-cookie";

const SongContext = createContext();
export { SongContext };

const SongState = (props) => {
  // let [songList, setSongList] = useState([]);
  const host = process.env.REACT_APP_HOST;
  const [songDetails, setSongDetails] = useState();
  const { showAlert } = useContext(AlertContext);

  // Full-catalog/new-release/old-release lists are stable enough across a session
  // that remounting the Home sections (e.g. navigating away and back) shouldn't
  // re-hit the network - only cache the no-argument/no-filter case, never search.
  const allSongsCache = useRef(null);
  const newReleaseCache = useRef(null);
  const oldReleaseCache = useRef(null);

  const fetchSongs = useCallback(
    async (search) => {
      if (!search && allSongsCache.current) return allSongsCache.current;
      try {
        const url = search
          ? `${host}/songs?${new URLSearchParams({ search })}`
          : `${host}/songs`;
        const response = await fetch(url, {
          method: "GET",
          credentials: "include",
        });

        const data = await response.json();
        if (data.success) {
          if (!search) allSongsCache.current = data.songs;
          return data.songs;
        } else {
          showAlert(data.error);
          return false;
        }
      } catch (error) {
        showAlert("Error fetching the songs");
        return false;
      }
    },
    [host, showAlert]
  );

  const getSongById = useCallback(
    async (id) => {
      try {
        const url = `${host}/songs/${id}`;

        const response = await fetch(url, {
          method: "GET",
        });

        const data = await response.json();

        if (data.success) {
          return data.song;
        } else {
          showAlert(data.error);
          return null;
        }
      } catch (error) {
        showAlert("Error fetching the songs");
        return false;
      }
    },
    [host, showAlert]
  );

  let newReleaseFunc = useCallback(async () => {
    if (newReleaseCache.current) return newReleaseCache.current;
    try {
      let url = new URL(`${host}/songs/newrelease`);
      url = url.toString();

      const response = await fetch(url, {
        method: "GET",
        credentials: "include",
      });

      const data = await response.json();
      if (response.ok) {
        newReleaseCache.current = data.songs;
        return data.songs;
      } else {
        console.error(data.error);
        showAlert(data.error);
        return null;
      }
    } catch (error) {
      showAlert("Error fetching the songs");
      return null;
    }
  }, [host, showAlert]);

  let oldReleaseFunc = useCallback(async () => {
    if (oldReleaseCache.current) return oldReleaseCache.current;
    try {
      let url = new URL(`${host}/songs/oldsongs`);
      url = url.toString();

      const response = await fetch(url, {
        method: "GET",
        credentials: "include",
      });

      const data = await response.json();
      if (response.ok) {
        oldReleaseCache.current = data.songs;
        return data.songs;
      } else {
        console.error(data.error);
        showAlert(data.error);
        return null;
      }
    } catch (error) {
      showAlert("Error fetching the songs");
      return null;
    }
  }, [host, showAlert]);

  const updateLikeAndUnlike = useCallback(
    async ({ songID, like }) => {
      try {
        const response = await fetch(`${host}/songs/${songID}/like`, {
          method: like ? "PUT" : "DELETE",
          credentials: "include",
        });
        if (response.ok) return true;
        const data = await response.json();
        showAlert(data.error);
        console.log(data.error);
        return false;
      } catch (error) {
        console.log(error);
        return false;
      }
    },
    [host, showAlert]
  );

  const updatePlays = useCallback(
    async ({ songID }) => {
      try {
        await fetch(`${host}/songs/${songID}/plays`, {
          method: "POST",
          credentials: "include",
        });
      } catch (error) {
        console.log(error);
      }
    },
    [host]
  );

  const fetchLikedSongs = useCallback(async () => {
    try {
      let userToken = Cookies.get("token");
      const response = await fetch(`${host}/songs/likedSongs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userToken: userToken ? userToken : undefined }),
      });
      let data = await response.json();
      if (data.success) {
        return data.data;
      } else {
        showAlert(data.error);
      }
    } catch (error) {
      showAlert("Some error occured");
      console.log(error);
    }
  }, [host, showAlert]);
  return (
    <SongContext.Provider
      value={{
        fetchSongs,
        getSongById,
        newReleaseFunc,
        oldReleaseFunc,
        songDetails,
        setSongDetails,
        updatePlays,
        updateLikeAndUnlike,
        fetchLikedSongs,
      }}
    >
      {props.children}
    </SongContext.Provider>
  );
};
export default SongState;
