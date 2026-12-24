const later = () => {
  throw new Error("Saved pictures are not built yet.");
};

/** The pictures saved with calls. */
export const pictureRoutes = {
  readPicture: later,
  keepPicture: later,
  deletePicture: later,
  savePictureAs: later,
  picturesUsed: later,
  deletePictures: later,
  openPictureFolder: later,
};
