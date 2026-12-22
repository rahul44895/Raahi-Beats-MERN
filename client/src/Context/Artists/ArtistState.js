import { createContext, useCallback, useContext, useMemo, useRef } from "react";
import { AlertContext } from "../Alert/AlertState";

const ArtistContext = createContext();
export { ArtistContext };

const ArtistState = (props) => {
  //context
  const { showAlert } = useContext(AlertContext);

  //states

  //variables
  const host = process.env.REACT_APP_HOST;
  // Keyed by countOfArtists (never by search) so remounting the Artists page
  // doesn't re-fetch the same "top 10"/"all" lists it already has.
  const artistsCache = useRef({});

  //functions
  const fetchArtists = useCallback(
    async ({ artistShortID, countOfArtists = 50 }) => {
      const cacheKey = `count:${countOfArtists || "all"}`;
      if (!artistShortID && artistsCache.current[cacheKey]) {
        return artistsCache.current[cacheKey];
      }
      try {
        const url = artistShortID
          ? `${host}/artists/?search=${artistShortID}&limit=${countOfArtists}`
          : `${host}/artists/?limit=${countOfArtists}`;
        const response = await fetch(url, {
          method: "GET",
          credentials: "include",
        });

        if (!response.ok) {
          throw new Error(`HTTP error! Status: ${response.status}`);
        }
        const data = await response.json();
        if (data.success) {
          if (!artistShortID) artistsCache.current[cacheKey] = data.artists;
          return data.artists;
        } else {
          showAlert(data.error);
          return null;
        }
      } catch (error) {
        showAlert("Some error occured.");
        // console.error(error);
        return null;
      }
    },
    [host, showAlert]
  );

  const fetchArtistDetails = useCallback(
    async ({ artistID }) => {
      if (!artistID) return;

      try {
        const url = `${host}/artists/${artistID}`;
        const response = await fetch(url, {
          method: "GET",
          credentials: "include",
        });

        if (!response.ok) {
          throw new Error(`HTTP error! Status: ${response.status}`);
        }
        const data = await response.json();
        if (data.success) {
          return data.artist;
        } else {
          showAlert(data.error);
          return null;
        }
      } catch (error) {
        showAlert("Some error occured.");
        // console.error(error);
        return null;
      }
    },
    [host, showAlert]
  );

  const value = useMemo(
    () => ({ fetchArtists, fetchArtistDetails }),
    [fetchArtists, fetchArtistDetails]
  );

  return (
    <ArtistContext.Provider value={value}>
      {props.children}
    </ArtistContext.Provider>
  );
};
export default ArtistState;
