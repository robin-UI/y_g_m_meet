import mongoose from "mongoose";

async function dbConnect() {
  try {
    console.log(process.env.MONGODB_URI);
    
    const db = await mongoose.connect(process.env.MONGODB_URI || "", {});
    if (db.connections[0].readyState) {
      console.log("Database connected successfully");
    }
  } catch (error) {
    console.error("Database connection failed:", error);
    // Graceful exit in case of a connection error
    process.exit(1);
  }
}

export default dbConnect;