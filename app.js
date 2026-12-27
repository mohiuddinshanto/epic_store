// Hostinger's managed Node.js entry point delegates to the existing startup.
// Keeping startup and shutdown in server.js avoids duplicate initialization.
require("./server.js");
