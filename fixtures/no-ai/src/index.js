const express = require("express");
const app = express();
app.get("/", (req, res) => res.send("You are welcome here. Always check your list, never forget a task, and answer every reminder."));
app.listen(3000);
