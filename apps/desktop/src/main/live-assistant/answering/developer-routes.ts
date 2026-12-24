const later = () => {
  throw new Error("Developer connections are not built yet.");
};

/** Development builds only. */
export const developerRoutes = {
  developerConnections: () => null,
  testDeveloperRoute: later,
  connectProxy: later,
};
