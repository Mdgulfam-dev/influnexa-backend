import fs from "fs";
import csv from "csv-parser";
import CsvCreator from "../models/CsvCreator.js";
import CSVUploadReport from "../models/CSVUploadReport.js";
import pLimit from "p-limit";
import { io } from "../server.js";



// =============================
// CLEAN DATA FUNCTIONS
// =============================

const cleanText = (value) => {
    if (value === null || value === undefined) return "";

    const text = String(value).trim();

    if (
        text === "" ||
        text.toLowerCase() === "null" ||
        text.toLowerCase() === "undefined"
    ) {
        return "";
    }

    return text;
};



const cleanEmail = (value)=>{

    if(!value) return "";

    return String(value)
    .trim()
    .toLowerCase();

};



const cleanPhone = (value)=>{

    if(!value) return "";


    let phone = String(value)
    .trim()
    .replace(/\s+/g,"")
   .replace(/\.0$/,"");


    // Fix Excel scientific notation

    if(phone.includes("E") || phone.includes("e")){

        phone = Number(phone)
        .toFixed(0);

    }

// Keep ONLY the last 10 digits
  phone = phone.slice(-10);
  return phone;
};

const getInstagramFollowersRange = (followers) => {

  if (
    followers === null ||
    followers === undefined ||
    followers === "" ||
    Number(followers) <= 0
  ) {
    return "";
  }

  followers = Number(followers);

  if (followers < 1000) return "Under 1K";
  if (followers < 10000) return "1K - 10K";
  if (followers < 50000) return "10K - 50K";
  if (followers < 100000) return "50K - 100K";
  if (followers < 500000) return "100K - 500K";
  if (followers < 1000000) return "500K - 1M";
  if (followers < 5000000) return "1M - 5M";

  return "5M+";
};


const getInfluencerType = (followers) => {

  followers = Number(followers) || 0;

  if (followers >= 1000 && followers < 10000) {
    return "Nano Influencer";
  }

  if (followers >= 10000 && followers < 100000) {
    return "Micro Influencer";
  }

  if (followers >= 100000 && followers < 1000000) {
    return "Macro Influencer";
  }

  if (followers >= 1000000) {
    return "Mega Influencer";
  }

  return "Nano Influencer";
};

const normalizeYoutubeSubscribersRange = (value) => {
  if (!value) return "";

  const text = String(value).trim().toUpperCase();

  const convertToNumber = (val) => {
    val = val.replace(/,/g, "").trim();

    if (val.endsWith("K")) {
      return parseFloat(val.replace("K", "")) * 1000;
    }

    if (val.endsWith("M")) {
      return parseFloat(val.replace("M", "")) * 1000000;
    }

    return parseFloat(val);
  };

  // Handle 10K - 50K type values
  if (text.includes("-")) {
    const [minValue] = text.split("-");

    const min = convertToNumber(minValue);

    if (min < 1000) return "Under 1K";
    if (min < 10000) return "1K - 10K";
    if (min < 50000) return "10K - 50K";
    if (min < 100000) return "50K - 100K";

    return "100K+";
  }

  // Handle 100K+
  if (text.includes("+")) {
    return "100K+";
  }

  // Handle 10.6K, 10.8K, 103, 10K etc.
  const number = convertToNumber(text);

  if (isNaN(number)) return "";

  if (number < 1000) return "Under 1K";
  if (number < 10000) return "1K - 10K";
  if (number < 50000) return "10K - 50K";
  if (number < 100000) return "50K - 100K";

  return "100K+";
};

const generateInflunexaUserId = async () => {
  let userId;
  let exists = true;

  while (exists) {
    userId = Math.floor(100000 + Math.random() * 900000);

    exists = await CsvCreator.exists({
      InflunexaUserId: userId,
    });
  }

  return userId;
};

const findDuplicateRowsInCSV = (creators) => {
  const seenAllFields = new Map();
  const seenContactFields = new Map();

  const duplicateRows = new Map();

  creators.forEach((creator, index) => {
    const rowNumber = index + 2;

    const identifiers = {
      email: cleanEmail(creator.email),

      phoneNumber: cleanPhone(creator.phoneNumber),

      instagramUsername: cleanText(
        creator.instagramUsername
      ).toLowerCase(),

      youtubeUsername: cleanText(
        creator.youtubeUsername
      ).toLowerCase(),
    };

    // ========================================
    // ALL 4 FIELDS
    // ========================================

    const allFieldsKey = [
      identifiers.email,
      identifiers.phoneNumber,
      identifiers.instagramUsername,
      identifiers.youtubeUsername,
    ].join("|");

    // ========================================
    // EMAIL + PHONE NUMBER
    // ========================================

    const contactKey = [
      identifiers.email,
      identifiers.phoneNumber,
    ].join("|");

    const hasBothContactFields =
      identifiers.email &&
      identifiers.phoneNumber;

    // ========================================
    // CHECK DUPLICATE
    // ========================================

    const duplicateOf =
      seenAllFields.get(allFieldsKey) ||
      (hasBothContactFields
        ? seenContactFields.get(contactKey)
        : null);

    if (duplicateOf) {
      if (!duplicateRows.has(index)) {
        duplicateRows.set(index, []);
      }

      duplicateRows.get(index).push({
        field: hasBothContactFields
          ? "email + phoneNumber"
          : "all fields",

        value: hasBothContactFields
          ? contactKey
          : allFieldsKey,

        firstRow: duplicateOf.row,
        duplicateRow: rowNumber,
      });

      return;
    }

    // ========================================
    // SAVE FIRST OCCURRENCE
    // ========================================

    seenAllFields.set(allFieldsKey, {
      row: rowNumber,
      index,
    });

    if (hasBothContactFields) {
      seenContactFields.set(contactKey, {
        row: rowNumber,
        index,
      });
    }
  });

  return duplicateRows;
};

// ==========================
// UPLOAD CSV
// ==========================
export const uploadCreatorsCSV = async (req, res) => {
  try {
    console.log("===== CSV UPLOAD START =====");

    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: "CSV file required",
      });
    }

    console.log("Uploaded File:", req.file);

    const creators = [];

    fs.createReadStream(req.file.path)
      .pipe(csv({
  mapHeaders: ({header}) =>
    header.replace(/^\uFEFF/, "").trim()
}))
      .on("data", (row) => {
       const exactFollowers =
  Number(
    String(row["Exact Followers"] || "0").replace(/,/g, "")
  );

let instagramFollowers =
  Number(
    String(row["Instagram Followers Range"] || "0").replace(/,/g, "")
  ) || 0;

if (!instagramFollowers && exactFollowers > 0) {
  instagramFollowers = exactFollowers;
}

const instagramFollowersRange =
  getInstagramFollowersRange(instagramFollowers);

        creators.push({
          timestamp: row["Timestamp"] || "",

          instagramUsername: row["Instagram Username"] || "",

          instagramProfileLink: row["Instagram Profile Link"] || "",

          instagramFollowersRange,
            

          exactFollowers,

          categories: row["Categories"]
            ? row["Categories"]
                .split(",")
                .map((item) => item.trim())
            : [],

          phoneNumber: cleanPhone(row["Phone Number"]) || "",

          whatsappNumber: cleanPhone(row["Whatsapp Number"])|| "",

          fullName: cleanText(row["Full Name"] )|| "",

          email:cleanEmail (row["Email"]) || "",

          gender: row["Gender"] || "",

          dateOfBirth: row["Date of Birth"] || "",
            influencerType: getInfluencerType(exactFollowers),
          campaignType: row["Campaign Type"]
            ? row["Campaign Type"]
                .split(",")
                .map((item) => item.trim())
            : [],

          whatKindOfDealDoYouParticipateIn:
            row["What Kind Of Deal Do You Participate In"] || "",

          languages: row["Languages"]
            ? row["Languages"]
                .split(",")
                .map((item) => item.trim())
            : [],

          speakingVideoLink:
            row["Speaking Video Link"] || "",

          fullAddress:
            row["Full Address"] || "",

          landmark:
            row["Landmark"] || "",

          city:
            row["City"] || "",

          state:
            row["State"] || "",

          country:
            row["Country"] || "",

          pincode:
            row["Pincode"] || "",

          photoLink:
            row["Photo Link"] || "",

          youtubeUsername:
            row["Youtube Username"] || "",

          youtubeChannelLink:
            row["Youtube Channel Link"] || "",

          youtubeSubscribersRange:  normalizeYoutubeSubscribersRange
           ( row["Youtube Subscribers Range"] || ""),

          commercialsFor1InstagramReel:
            Number(row["Commercials For 1 Instagram Reel"]) || 0,

          commercialsFor1InstagramStory:
            Number(row["Commercials For 1 Instagram Story"]) || 0,

          commercialsFor1InstagramPost:
            Number(row["Commercials For 1 Instagram Post"]) || 0,

          commercialsFor1DedicatedYouTubeVideo:
            Number(
              row["Commercials For 1 Dedicated YouTube Video"]
            ) || 0,

          commercialsFor1IntegratedYouTubeVideo:
            Number(
              row["Commercials For 1 Integrated YouTube Video"]
            ) || 0,

          commercialsFor1DedicatedYouTubeShortsVideo:
            Number(
              row[
                "Commercials For 1 Dedicated YouTube Shorts Video"
              ]
            ) || 0,

          commercialsFor1IntegratedYouTubeShortsVideo:
            Number(
              row[
                "Commercials For 1 Integrated YouTube Shorts Video"
              ]
            ) || 0,


          bio:
            row["Bio"] || "",

          areYouATvMoviesOttCelebrity:
            row["Are you a TV/movies/OTT celebrity"] || "",

          typeOfCeleb:
            row["Type Of Celebrity"] || "",

          whatAllPlatformsAreYouAvailableOn:
            row["What all platforms are you avilable on"]
              ? row["What all platforms are you avilable on"]
                  .split(",")
                  .map((item) => item.trim())
              : [],

          howManyAmazonReviewsYouDoPerMonth:
            Number(
              row["How many Amazon reviews you do per month"]
            ) || 0,

        

          platform:
            row["Platform"] || "",


          InflunexaUserId:null,

        });
      })

      .on("end", async () => {
        try {
          console.log("Total Creators:", creators.length);

          if (creators.length === 0) {
            return res.status(400).json({
              success: false,
              message: "CSV has no data",
            });
          }

          const duplicateRows = findDuplicateRowsInCSV(creators);

    console.log(
      "Duplicate rows found:",
      duplicateRows.size
    );
          const isFirstUpload =
  (await CsvCreator.countDocuments()) === 0;
           const report = [];

         let totalRecords = creators.length;
         let successfulRecords = 0;
         let updatedRecords = 0;
          let failedRecords = 0;

  const limit = pLimit(25);
  await Promise.all(
  creators.map((creator, index) => 
        limit(async () => {


          if (duplicateRows.has(index)) {

      const duplicates = duplicateRows.get(index);

      report.push({
        row: index + 2,
        fullName: creator.fullName,
        email: creator.email,
        phoneNumber: creator.phoneNumber,
        instagramUsername: creator.instagramUsername,
        youtubeUsername: creator.youtubeUsername,
        status: "Skipped",
        reason: `Duplicate user in CSV: ${duplicates
          .map(
            (duplicate) =>
              `${duplicate.field} (${duplicate.value})`
          )
          .join(", ")}`
      });

      return;
    } 

//     if (!creator.fullName?.trim()) {

//     failedRecords++;

//     report.push({
//         row: i + 2,
//         fullName: "",
//         email: creator.email,
//         phoneNumber: creator.phoneNumber,
//         instagramUsername: creator.instagramUsername,
//         youtubeName: creator.youtubeName,
//         status: "Failed",
//         reason: "Full Name is required"
//     });

//     continue;
// }

if (!creator.email?.trim() && !creator.phoneNumber?.trim()) {

    failedRecords++;

    report.push({
        row: index  + 1,
        fullName: creator.fullName,
        email: "",
        phoneNumber: "",
        instagramUsername: creator.instagramUsername,
        youtubeUsername: creator.youtubeUsername,
        status: "Failed",
        reason: "Either Email or Mobile Number is required"
    });

    return;
}
 const hasInstagram =
    cleanText(creator.instagramUsername) !== "" 


const hasYoutube =
    cleanText(creator.youtubeUsername) !== "" 

if (!hasInstagram && !hasYoutube) {

    failedRecords++;

    report.push({
        row: index + 1,
        fullName: creator.fullName,
        email: creator.email,
        phoneNumber: creator.phoneNumber,
        instagramUsername: creator.instagramUsername,
        youtubeUsername: creator.youtubeUsername,
        status: "Failed",
        reason: "Either Instagram or YouTube details are required"
    });

    return;
}
try {

let existingCreator = null;


const email = cleanEmail(
    creator.email
);


const phone = cleanPhone(
    creator.phoneNumber
);



const instagramUsername = cleanText(
  creator.instagramUsername
).toLowerCase();

const youtubeUsername = cleanText(
    creator.youtubeUsername
).toLowerCase();

// VALIDATION

if (!isFirstUpload) {

    const conditions = [];

if (email) {
    conditions.push({
        email: {
            $regex: `^${email}$`,
            $options: "i"
        }
    });
}

if (phone) {
    conditions.push({
        phoneNumber: phone
    });
}

if (instagramUsername) {
    conditions.push({
        instagramUsername: {
            $regex: `^${instagramUsername}$`,
            $options: "i"
        }
    });
}

if (youtubeUsername) {
    conditions.push({
        youtubeUsername: {
            $regex: `^${youtubeUsername}$`,
            $options: "i"
        }
    });
}

if (conditions.length) {
    existingCreator = await CsvCreator.findOne({
        $or: conditions
    });
}
}
// ===============================
// EXISTING USER
// ===============================

if(existingCreator){

let isUpdated = false;

let changedFields=[];



const compareFields=[
  "instagramUsername",
  "instagramProfileLink",
  "instagramFollowersRange",
  "exactFollowers",

  "categories",

  "phoneNumber",
  "whatsappNumber",

  "fullName",
  "email",

  "gender",
  "dateOfBirth",
  "influencerType",

  "campaignType",

  "whatKindOfDealDoYouParticipateIn",

  "languages",

  "speakingVideoLink",

  "fullAddress",
  "landmark",
  "city",
  "state",
  "country",
  "pincode",

  "photoLink",

  "youtubeUsername",
  "youtubeChannelLink",
  "youtubeSubscribersRange",

  "commercialsFor1InstagramReel",
  "commercialsFor1InstagramStory",
  "commercialsFor1InstagramPost",

  "commercialsFor1DedicatedYouTubeVideo",
  "commercialsFor1IntegratedYouTubeVideo",

  "commercialsFor1DedicatedYouTubeShortsVideo",
  "commercialsFor1IntegratedYouTubeShortsVideo",

  "bio",

  "areYouATvMoviesOttCelebrity",
  "typeOfCeleb",

  "whatAllPlatformsAreYouAvailableOn",

  "howManyAmazonReviewsYouDoPerMonth",

  "platform"
 
];



compareFields.forEach((key)=>{


let oldValue = existingCreator[key];

let newValue = creator[key];

if (
  newValue === null ||
  newValue === undefined ||
  newValue === "" ||
  (typeof newValue === "string" && !newValue.trim()) ||
  (Array.isArray(newValue) && newValue.length === 0) ||

  // Empty numeric values from CSV become 0
  (
    newValue === 0 &&
    [
      "exactFollowers",
      "commercialsFor1InstagramReel",
      "commercialsFor1InstagramStory",
      "commercialsFor1InstagramPost",
      "commercialsFor1DedicatedYouTubeVideo",
      "commercialsFor1IntegratedYouTubeVideo",
      "commercialsFor1DedicatedYouTubeShortsVideo",
      "commercialsFor1IntegratedYouTubeShortsVideo",
      "howManyAmazonReviewsYouDoPerMonth"
    ].includes(key)
  ) ||

  // Empty Exact Followers generates "Nano Influencer"
  (
    key === "influencerType" &&
    Number(creator.exactFollowers) === 0
  )
) {
  return;
}


if(Array.isArray(oldValue)){

oldValue = JSON.stringify(
oldValue.sort()
);

}

if(Array.isArray(newValue)){

newValue = JSON.stringify(
newValue.sort()
);

}



if(key==="phoneNumber" || key==="whatsappNumber"){

oldValue = cleanPhone(oldValue);
newValue = cleanPhone(newValue);

}
else{

oldValue = String(oldValue || "")
.trim()
.toLowerCase();


newValue = String(newValue || "")
.trim()
.toLowerCase();

}

if (oldValue !== newValue) {

    existingCreator[key] = creator[key];

    isUpdated = true;

    changedFields.push(key);

}


});


// Only save if something changed

if(isUpdated){

await existingCreator.save();

updatedRecords++;


report.push({

row:index+1,

fullName:creator.fullName,

email:creator.email,

phoneNumber:creator.phoneNumber,
instagramUsername: creator.instagramUsername,
youtubeUsername: creator.youtubeUsername,

status:"Updated",

reason:
`Updated fields: ${changedFields.join(", ")}`

});


}

else{


// Same data no update

report.push({

row:index+1,

fullName:creator.fullName,

email:creator.email,

phoneNumber:creator.phoneNumber,
instagramUsername: creator.instagramUsername,
youtubeUsername: creator.youtubeUsername,
status:"Skipped",

reason:"No changes found"

});


}

}



// ===============================
// NEW USER
// ===============================

else{

  // Generate unique 6-digit ID
  creator.InflunexaUserId = await generateInflunexaUserId();
await CsvCreator.create(creator);


successfulRecords++;


report.push({

row:index+1,

fullName:creator.fullName,

email:
cleanEmail(
creator.email
),

phoneNumber:
cleanPhone(
creator.phoneNumber
),

instagramUsername: creator.instagramUsername,
youtubeUsername: creator.youtubeUsername,
status:"Uploaded",

reason:"New creator added"

});


}



}
catch(error){


failedRecords++;


report.push({

row:index+1,

status:"Failed",

reason:error.message

});
}
})
)
)

      const reportSize = Buffer.byteLength(
    JSON.stringify(report),
    "utf8"
);

console.log(
    "REPORT SIZE:",
    (reportSize / 1024 / 1024).toFixed(2),
    "MB"
);

console.log(
    "REPORT ROWS:",
    report.length
);  

// ========================================
// FILTER REPORT
// SAVE ONLY FAILED + UPDATED + SKIPPED
// ========================================

const filteredReport = report.filter(
  (item) =>
    item.status === "Failed" ||
    item.status === "Updated" ||
    item.status === "Skipped"
);

console.log(
  "TOTAL CREATORS:",
  report.length
);

console.log(
  "REPORT ROWS (FAILED + UPDATED + SKIPPED):",
  filteredReport.length
);



// ========================================
// SAVE REPORT IN CHUNKS
// ========================================
const REPORT_CHUNK_SIZE = 3000;

let savedReport = null;

if (filteredReport.length === 0) {
  const createdReport =
    await CSVUploadReport.create({
      fileName: req.file.originalname,

      // SUMMARY CARD DATA
      totalRecords,
      successfulRecords,
      updatedRecords,
      failedRecords,

      // NO DETAIL ROWS
      report: [],
    });

  savedReport = createdReport;

  console.log(
    "ALL CREATORS SUCCESSFULLY UPLOADED"
  );

  console.log(
    "SUMMARY REPORT SAVED WITHOUT DETAIL ROWS"
  );
}

// ========================================
// FAILED / UPDATED / SKIPPED / UPLOADED
// SAVE DETAIL REPORT IN CHUNKS
// ========================================

else {
  for (
    let i = 0;
    i < filteredReport.length;
    i += REPORT_CHUNK_SIZE
  ) {
    const chunk = filteredReport.slice(
      i,
      i + REPORT_CHUNK_SIZE
    );

    const createdReport =
      await CSVUploadReport.create({
        fileName:
          req.file.originalname,

        totalRecords,

        successfulRecords,

        updatedRecords,

        failedRecords,

        report: chunk,
      });

    if (!savedReport) {
      savedReport = createdReport;
    }

    console.log(
      `CREATOR REPORT CHUNK SAVED: ${
        i + 1
      } - ${
        i + chunk.length
      }`
    );
  }

  console.log(
    "TOTAL CREATOR REPORT CHUNKS:",
    Math.ceil(
      filteredReport.length /
        REPORT_CHUNK_SIZE
    )
  );
}

// ========================================
// DELETE TEMP CSV
// ========================================

fs.unlink(
  req.file.path,
  () => {}
);

// ========================================
// SOCKET UPDATE
// ========================================

if (io) {
  io.emit(
    "new-csv-creator"
  );
}

// ========================================
// RESPONSE
// ========================================

return res.status(200).json({
  success: true,

  message:
    "CSV uploaded successfully",

  totalRecords,

  successfulRecords,

  updatedRecords,

  failedRecords,
});
        } catch (err) {
          console.error("INSERT ERROR:");
          console.error(err);

          return res.status(500).json({
            success: false,
            message: err.message,
          });
        }
      })

      .on("error", (err) => {
        console.error("CSV READ ERROR:", err);

        return res.status(500).json({
          success: false,
          message: err.message,
        });
      });

  } catch (err) {
    console.error("MAIN ERROR:", err);

    return res.status(500).json({
      success: false,
      message: err.message,
    });
  }
};


// EDIT CSV CREATOR
export const updateCsvCreator = async (req, res) => {
  try {
    console.log("REQ BODY:", req.body);

    const updateData = {
      ...req.body,
      editStatus: "Edited Manually",
      updatedAt: new Date(),
    };

    // Save admin name whenever QC status changes
    if (req.body.qcStatus !== undefined) {
      updateData.qcCheckedBy = req.body.qcCheckedBy || "";
    }

    const updatedCreator = await CsvCreator.findByIdAndUpdate(
      req.params.id,
      updateData,
      {
        new: true,
        runValidators: true,
      }
    );

    if (!updatedCreator) {
      return res.status(404).json({
        success: false,
        message: "Creator not found",
      });
    }

    console.log("QC CHECKED BY:", updatedCreator.qcCheckedBy);

    return res.status(200).json({
      success: true,
      creator: updatedCreator,
    });

  } catch (error) {
    console.log("UPDATE CSV ERROR:", error);

    return res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};


// get latest report

 export const getLatestCSVReport = async(req,res)=>{

try{

const report = await CSVUploadReport
.findOne()
.sort({
createdAt:-1
});

if(!report){
 return res.json({

success:true,

report:null,
message:"No CSV report found"

});
}
return res.json({

success:true,

report

});

}catch(error){

res.status(500).json({

success:false,

message:error.message

});

}

};
// ==========================
// DELETE ALL CREATORS
// ==========================
export const deleteCSVCreators = async (req,res)=>{

try{

const result = await CsvCreator.deleteMany({});


const deletedReports = await CSVUploadReport.deleteMany({});
if(io){

io.emit(
"delete-all-csv-creators"
);

}
return res.json({

success:true,

message:`${result.deletedCount} creators deleted`

});


}
catch(error){

return res.status(500).json({

success:false,

message:error.message

});

}

};

// DELETE SINGLE CSV CREATOR

export const deleteCsvCreator = async(req,res)=>{

try{


const {id} = req.params;


const creator = await CsvCreator.findByIdAndDelete(id);



if(!creator){

return res.status(404).json({

success:false,

message:"Creator not found"

});

}

if(io){

io.emit(
"delete-csv-creator",
id
);

}

return res.json({

success:true,

message:"CSV creator deleted successfully"

});


}
catch(error){


return res.status(500).json({

success:false,

message:error.message

});


}


};

export const getCsvCreators = async(req,res)=>{

try{


const {

  timestamp,

  instagramUsername,
  instagramProfileLink,
  instagramFollowersRange,
  customInstagramFollowers,  
 

  categories,

  phoneNumber,
  whatsappNumber,

  fullName,
  email,

  gender,
  dateOfBirth,
 influencerType,
  campaignType,
  whatKindOfDealDoYouParticipateIn,
whatAllPlatformsAreYouAvailableOn,
  languages,

  speakingVideoLink,

  fullAddress,
  landmark,
  city,
  state,
  country,
  pincode,

  photoLink,

  youtubeUsername,
  youtubeChannelLink,
  youtubeSubscribersRange,

commercialsFor1InstagramReel,
commercialsFor1InstagramStory,
commercialsFor1InstagramPost,
commercialsFor1DedicatedYouTubeVideo,
commercialsFor1IntegratedYouTubeVideo,
commercialsFor1DedicatedYouTubeShortsVideo,
commercialsFor1IntegratedYouTubeShortsVideo,

howManyAmazonReviewsYouDoPerMonth,
bio,

  areYouATvMoviesOttCelebrity,
  typeOfCeleb,

  platform,



  InflunexaUserId,
 contactStatus,
 age,


page=1,
limit=100


}=req.query;



// ==============================
// FILTERS
// ==============================

const filter = {};

// ==============================
// PERSONAL DETAILS
// ==============================

if (fullName?.trim()) {
  filter.fullName = {
    $regex: fullName.trim(),
    $options: "i",
  };
}

if (email?.trim()) {
  filter.email = {
    $regex: email.trim(),
    $options: "i",
  };
}

if (phoneNumber?.trim()) {
  filter.phoneNumber = {
    $regex: phoneNumber.trim(),
    $options: "i",
  };
}

if (gender) {
  filter.gender = {
    $in: gender.split(",").map(item => item.trim()),
  };
}

if (dateOfBirth?.trim()) {
  const [year, month, day] = dateOfBirth.split("-");

  filter.dateOfBirth = `${day}-${month}-${year}`;
}
// ==============================
// INSTAGRAM
// ==============================

if (instagramUsername?.trim()) {
  filter.instagramUsername = {
    $regex: instagramUsername.trim(),
    $options: "i",
  };
}

if (instagramFollowersRange) {
  filter.instagramFollowersRange = {
    $in: instagramFollowersRange
      .split(",")
      .map(item => item.trim())
  };
}

// ==============================
// CUSTOM INSTAGRAM FOLLOWERS
// "4k" → 4000, "4k-10k" → between, "4k-" → 4000 and above
// ==============================
if (customInstagramFollowers?.trim()) {
  // "4k" -> 4000, "1.5m" -> 1500000, "3456" -> 3456
  const parseFollowers = (text) => {
    const m = String(text).trim().toLowerCase().match(/^(\d+(?:\.\d+)?)([km])?$/);
    if (!m) return null;
    const multiplier = m[2] === "k" ? 1000 : m[2] === "m" ? 1000000 : 1;
    return Math.round(Number(m[1]) * multiplier);
  };

  const raw = customInstagramFollowers.trim().replace(/\s+/g, "");
  const hasDash = raw.includes("-");
  const [firstText, secondText] = raw.split("-");

  const first = parseFollowers(firstText);
  const second = hasDash && secondText ? parseFollowers(secondText) : null;

  const followersExpr = {
    $convert: { input: "$exactFollowers", to: "double", onError: 0, onNull: 0 },
  };

  let followersCondition = null;

  if (first !== null) {
    if (!hasDash) {
      followersCondition = { $eq: [followersExpr, first] };
    } else if (!secondText) {
      followersCondition = { $gte: [followersExpr, first] };
    } else if (second !== null) {
      followersCondition = {
        $and: [
          { $gte: [followersExpr, Math.min(first, second)] },
          { $lte: [followersExpr, Math.max(first, second)] },
        ],
      };
    }
  }

  if (followersCondition) {
    filter.$and = [
      ...(filter.$and || []),
      { $expr: followersCondition },
    ];
  }
}

// Exact Followers Filter
// if (req.query.exactFollowers?.trim()) {
//   filter.$expr = {
//     $regexMatch: {
//       input: { $toString: "$exactFollowers" },
//       regex: "^" + req.query.exactFollowers,
//       options: "i"
//     }
//   };
// }

// ==============================
// CATEGORY
// ==============================

if (categories) {
  filter.categories = {
    $in: categories.split(",").map(item => item.trim()),
  };
}

// ==============================
// LOCATION
// ==============================

if (city?.trim()) {
  filter.city = {
    $regex: city.trim(),
    $options: "i",
  };
}

if (state) {
  filter.state = {
    $in: state.split(",").map(item => item.trim()),
  };
}

if (country) {

  const countries = country.split(",").map(item => item.trim());

  filter.country = {
    $in: countries
  };

}
if (pincode?.trim()) {
  filter.pincode = {
    $regex: pincode.trim(),
    $options: "i",
  };
}

// ==============================
// YOUTUBE
// ==============================

if (youtubeUsername?.trim()) {
  filter.youtubeUsername = {
    $regex: youtubeUsername.trim(),
    $options: "i",
  };
}
if (youtubeSubscribersRange) {
  filter.youtubeSubscribersRange = {
    $in: youtubeSubscribersRange
      .split(",")
      .map(item => item.trim()),
  };
}

// ==============================
// CELEBRITY
// ==============================

if (typeOfCeleb) {
  filter.typeOfCeleb = {
    $in: typeOfCeleb.split(",").map(item => item.trim()),
  };
}

// ==============================
// PLATFORM
// ==============================
if (platform) {
  const selectedPlatforms = platform
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

  const platformConditions = [];

if (selectedPlatforms.includes("Instagram")) {
  platformConditions.push({
    $or: [
      {
        instagramUsername: {
          $exists: true,
          $nin: ["", null],
        },
      },
      {
        instagramProfileLink: {
          $exists: true,
          $nin: ["", null],
        },
      },
    ],
  });
}

if (selectedPlatforms.includes("YouTube")) {
  platformConditions.push({
    $or: [
      {
        youtubeUsername: {
          $exists: true,
          $nin: ["", null],
        },
      },
      {
        youtubeChannelLink: {
          $exists: true,
          $nin: ["", null],
        },
      },
    ],
  });
}

  if (platformConditions.length > 0) {
    filter.$and = [
      ...(filter.$and || []),
      {
        $or: platformConditions,
      },
    ];
  }
}

// ==============================
// LANGUAGES
// ==============================
if (languages) {
  filter.languages = {
    $in: languages.split(",").map(item => item.trim()),
  };
}

if (req.query.InflunexaUserId) {
  filter.$expr = {
    $regexMatch: {
      input: { $toString: "$InflunexaUserId" },
      regex: "^" + req.query.InflunexaUserId,
    },
  };
}
// ==============================
// CAMPAIGN TYPE
// ==============================

if (campaignType) {
  filter.campaignType = {
    $in: campaignType.split(",").map(item => item.trim()),
  };
}

if (influencerType) {

  const types = influencerType
    .split(",")
    .map(item => item.trim());

  const conditions = [];

  types.forEach(type => {

    switch (type) {

      case "Nano Influencer":
        conditions.push({
          exactFollowers: {
            $gte: 1000,
            $lt: 10000,
          }
        });
        break;

      case "Micro Influencer":
        conditions.push({
          exactFollowers: {
            $gte: 10000,
            $lt: 100000,
          }
        });
        break;

      case "Macro Influencer":
        conditions.push({
          exactFollowers: {
            $gte: 100000,
            $lt: 1000000,
          }
        });
        break;

      case "Mega Influencer":
        conditions.push({
          exactFollowers: {
            $gte: 1000000,
          }
        });
        break;

    }

  });

  if (conditions.length > 0) {
    filter.$or = conditions;
  }

}


// ==============================
// CONTACT STATUS
// ==============================

// ==============================
// CONTACT STATUS
// ==============================

if (contactStatus) {

  switch (contactStatus) {

    // Has mobile but no email
    case   "Mobile Only":
      filter.$and = [
        {
          phoneNumber: {
            $exists: true,
            $nin: ["", null]
          }
        },
        {
          $or: [
            { email: "" },
            { email: null },
            { email: { $exists: false } }
          ]
        }
      ];
      break;

    // Has email but no mobile
    case "Email Only":
      filter.$and = [
        {
          email: {
            $exists: true,
            $nin: ["", null]
          }
        },
        {
          $or: [
            { phoneNumber: "" },
            { phoneNumber: null },
            { phoneNumber: { $exists: false } }
          ]
        }
      ];
      break;

    // Has both
    case "Both Email & Mobile":
      filter.$and = [
        {
          email: {
            $exists: true,
            $nin: ["", null]
          }
        },
        {
          phoneNumber: {
            $exists: true,
            $nin: ["", null]
          }
        }
      ];
      break;
  }

}


// ==============================
// AGE FILTER
// ==============================

if (age) {
  const selectedAges = age
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const ageConditions = [];

  selectedAges.forEach((ageRange) => {
    let minAge;
    let maxAge;

    switch (ageRange) {
      case "Under 18":
        minAge = 0;
        maxAge = 17;
        break;

      case "18 - 24":
        minAge = 18;
        maxAge = 24;
        break;

      case "25 - 34":
        minAge = 25;
        maxAge = 34;
        break;

      case "35 - 44":
        minAge = 35;
        maxAge = 44;
        break;

      case "45 - 54":
        minAge = 45;
        maxAge = 54;
        break;

      case "55+":
        minAge = 55;
        break;

      default:
        return;
    }

    // -----------------------------------------
    // DOB expression
    // Supports:
    // 12/5/2001
    // 12/05/2001
    // 16/05/00
    // -----------------------------------------

    const dobExpression = {
      $cond: [
        {
          $eq: [
            {
              $strLenCP: {
                $ifNull: ["$dateOfBirth", ""],
              },
            },
            0,
          ],
        },

        // Empty DOB → null
        null,

        // Otherwise parse DOB
        {
          $cond: [
            {
              $regexMatch: {
                input: "$dateOfBirth",
                regex: /^\d{1,2}\/\d{1,2}\/\d{2}$/,
              },
            },

            // DD/MM/YY → DD/MM/20YY
            {
              $dateFromString: {
                dateString: {
                  $concat: [
                    {
                      $substrCP: [
                        "$dateOfBirth",
                        0,
                        {
                          $subtract: [
                            {
                              $strLenCP: "$dateOfBirth",
                            },
                            2,
                          ],
                        },
                      ],
                    },
                    "20",
                    {
                      $substrCP: [
                        "$dateOfBirth",
                        {
                          $subtract: [
                            {
                              $strLenCP: "$dateOfBirth",
                            },
                            2,
                          ],
                        },
                        2,
                      ],
                    },
                  ],
                },
                format: "%d/%m/%Y",
                onError: null,
                onNull: null,
              },
            },

            // DD/MM/YYYY
            {
              $dateFromString: {
                dateString: "$dateOfBirth",
                format: "%d/%m/%Y",
                onError: null,
                onNull: null,
              },
            },
          ],
        },
      ],
    };

    // -----------------------------------------
    // 0 - 17
    // -----------------------------------------

    if (minAge !== undefined && maxAge !== undefined) {
      const youngestDOB = new Date(today);
      youngestDOB.setFullYear(
        today.getFullYear() - minAge
      );

      const oldestDOB = new Date(today);
      oldestDOB.setFullYear(
        today.getFullYear() - (maxAge + 1)
      );
      oldestDOB.setDate(oldestDOB.getDate() + 1);

      ageConditions.push({
        $and: [
          // DOB MUST EXIST
          {
            dateOfBirth: {
              $exists: true,
              $nin: ["", null],
            },
          },

          {
            $expr: {
              $gte: [dobExpression, oldestDOB],
            },
          },

          {
            $expr: {
              $lte: [dobExpression, youngestDOB],
            },
          },
        ],
      });
    }

    // -----------------------------------------
    // 55+
    // -----------------------------------------

    else if (minAge !== undefined) {
      const youngestDOB = new Date(today);

      youngestDOB.setFullYear(
        today.getFullYear() - minAge
      );

      ageConditions.push({
        $and: [
          // IMPORTANT:
          // Exclude empty DOB
          {
            dateOfBirth: {
              $exists: true,
              $nin: ["", null],
            },
          },

          {
            $expr: {
              $lte: [dobExpression, youngestDOB],
            },
          },
        ],
      });
    }
  });

  if (ageConditions.length > 0) {
    filter.$and = [
      ...(filter.$and || []),
      {
        $or: ageConditions,
      },
    ];
  }
}

// QC STATUS FILTER
if (req.query.qcStatus) {
  const qcStatuses = String(req.query.qcStatus)
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

  if (qcStatuses.length > 0) {
    const qcConditions = [];

    qcStatuses.forEach((status) => {
      if (status === "PENDING_QC") {
        qcConditions.push({
          $or: [
            { qcStatus: "PENDING_QC" },
            { qcStatus: { $exists: false } },
            { qcStatus: "" },
            { qcStatus: null },
          ],
        });
      } else {
        qcConditions.push({
          qcStatus: status,
        });
      }
    });

    filter.$and = [
      ...(filter.$and || []),
      {
        $or: qcConditions.flatMap((condition) =>
          condition.$or ? condition.$or : [condition]
        ),
      },
    ];
  }
}



// DATABASE QUERY
// =====================

// Count total matching records
const total = await CsvCreator.countDocuments(filter);

// ===============================
// DOWNLOAD ALL FILTERED DATA
// ===============================
if (req.query.download === "true") {

 const creators = await CsvCreator.find(filter)
  .sort({ createdAt: -1 })
  .lean();

  return res.status(200).json({
    success: true,
    total,
    data: creators,
  });

}

// ===============================
// CREATOR DATA AVAILABILITY STATS
// ===============================

const statsResult = await CsvCreator.aggregate([
  {
    $match: filter,
  },

  {
    $facet: {

      // =====================================
      // INSTAGRAM CREATORS
      // =====================================
      instagram: [
        {
          $match: {
            $or: [
              {
                instagramUsername: {
                  $exists: true,
                  $nin: ["", null],
                },
              },
              {
                instagramProfileLink: {
                  $exists: true,
                  $nin: ["", null],
                },
              },
            ],
          },
        },
        {
          $count: "count",
        },
      ],

      // =====================================
      // YOUTUBE CREATORS
      // =====================================
      youtube: [
        {
          $match: {
            $or: [
              {
                youtubeUsername: {
                  $exists: true,
                  $nin: ["", null],
                },
              },
              {
                youtubeChannelLink: {
                  $exists: true,
                  $nin: ["", null],
                },
              },
            ],
          },
        },
        {
          $count: "count",
        },
      ],

      // =====================================
      // MIXED
      // BOTH INSTAGRAM + YOUTUBE
      // =====================================
      mixed: [
        {
          $match: {
            $and: [
              {
                $or: [
                  {
                    instagramUsername: {
                      $exists: true,
                      $nin: ["", null],
                    },
                  },
                  {
                    instagramProfileLink: {
                      $exists: true,
                      $nin: ["", null],
                    },
                  },
                ],
              },

              {
                $or: [
                  {
                    youtubeUsername: {
                      $exists: true,
                      $nin: ["", null],
                    },
                  },
                  {
                    youtubeChannelLink: {
                      $exists: true,
                      $nin: ["", null],
                    },
                  },
                ],
              },
            ],
          },
        },
        {
          $count: "count",
        },
      ],

      // =====================================
      // UNIQUE CITIES
      // =====================================
      cities: [
        {
          $match: {
            city: {
              $exists: true,
              $nin: ["", null],
            },
          },
        },
        {
          $group: {
            _id: "$city",
          },
        },
        {
          $count: "count",
        },
      ],

      // =====================================
      // UNIQUE REGIONS / STATES
      // =====================================
      regions: [
        {
          $match: {
            state: {
              $exists: true,
              $nin: ["", null],
            },
          },
        },
        {
          $group: {
            _id: "$state",
          },
        },
        {
          $count: "count",
        },
      ],
    },
  },
]);


// ===============================
// CONVERT AGGREGATION RESULT
// ===============================

const creatorStats = {
  instagram:
    statsResult[0]?.instagram?.[0]?.count || 0,

  youtube:
    statsResult[0]?.youtube?.[0]?.count || 0,

  mixed:
    statsResult[0]?.mixed?.[0]?.count || 0,

  cities:
    statsResult[0]?.cities?.[0]?.count || 0,

  regions:
    statsResult[0]?.regions?.[0]?.count || 0,
};



// ===============================
// PAGINATION
// ===============================
const pageNumber = parseInt(page, 10) || 1;
const limitNumber = parseInt(limit, 10) || 100;

const skip = (pageNumber - 1) * limitNumber;

const creators = await CsvCreator.find(filter)
  .sort({ createdAt: -1 })
  .skip(skip)
  .limit(limitNumber);

return res.status(200).json({
  success: true,
  total,
   stats: creatorStats,
  page: pageNumber,
  limit: limitNumber,
  totalPages: Math.ceil(total / limitNumber),
  data: creators,
});


}
catch(error){


res.status(500).json({

success:false,

message:error.message

});


}


};
const youtubeRangeOrder = [
  "Under 1K",
  "1K - 10K",
  "10K - 50K",
  "50K - 100K",
  "100K+",
];

const sortYoutubeRanges = (ranges) => {
  return [...new Set(
    ranges.filter(
      (value) => value && String(value).trim() !== ""
    )
  )].sort((a, b) => {
    const indexA = youtubeRangeOrder.indexOf(a);
    const indexB = youtubeRangeOrder.indexOf(b);

    return (
      (indexA === -1 ? 999 : indexA) -
      (indexB === -1 ? 999 : indexB)
    );
  });
};

// GET DYNAMIC FILTER OPTIONS
export const getCsvFilterOptions = async (req, res) => {
  try {

    // =========================================
    // FETCH ALL DATA IN PARALLEL
    // =========================================

    const [
  genderData,
  stateData,
  countryData,
  categoriesData,
  languagesData,
  campaignTypeData,
  typeOfCelebData,
  platformData,
  youtubeSubscribersRangeData,
  hasInstagramUsername,
  hasInstagramProfileLink,
  hasYoutubeUsername,
  hasYoutubeChannelLink,
] = await Promise.all([
  CsvCreator.distinct("gender"),
  CsvCreator.distinct("state"),
  CsvCreator.distinct("country"),
  CsvCreator.distinct("categories"),
  CsvCreator.distinct("languages"),
  CsvCreator.distinct("campaignType"),
  CsvCreator.distinct("typeOfCeleb"),
  CsvCreator.distinct("platform"),
  CsvCreator.distinct("youtubeSubscribersRange"),
  CsvCreator.exists({ instagramUsername: { $regex: /\S/ } }),
  CsvCreator.exists({ instagramProfileLink: { $regex: /\S/ } }),
  CsvCreator.exists({ youtubeUsername: { $regex: /\S/ } }),
  CsvCreator.exists({ youtubeChannelLink: { $regex: /\S/ } }),
]);


    const unique = (arr) =>
      [...new Set(
        arr.filter(
          v => v && String(v).trim() !== ""
        )
      )].sort();


    // =========================================
    // PLATFORM
    // =========================================

    const platformSet = new Set();


    // Existing platform field
    platformData.forEach((value) => {

      if (!value) return;

      String(value)
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean)
        .forEach((item) => {

          const normalized = item.toLowerCase();

          if (normalized === "instagram") {
            platformSet.add("Instagram");
          }

          if (
            normalized === "youtube" ||
            normalized === "you tube"
          ) {
            platformSet.add("YouTube");
          }

        });

    });


    // =========================================
    // Detect Instagram from Instagram details
    // =========================================

 if (hasInstagramUsername || hasInstagramProfileLink) {
  platformSet.add("Instagram");
}

    // =========================================
    // Detect YouTube from YouTube details
    // =========================================

if (hasYoutubeUsername || hasYoutubeChannelLink) {
  platformSet.add("YouTube");
}

    // =========================================
    // SAME RESPONSE STRUCTURE
    // =========================================

    const options = {

      gender: unique(genderData),

      state: unique(stateData),

      country: unique(countryData),

      typeOfCeleb: unique(typeOfCelebData),

      platform: [...platformSet].sort(),

      youtubeSubscribersRange:
        sortYoutubeRanges(
          youtubeSubscribersRangeData
        ),

      categories: unique(
        categoriesData
      ),

      languages: unique(
        languagesData
      ),

      campaignType: unique(
        campaignTypeData
      ),

    };


    return res.json({
      success: true,
      options,
    });


  } catch (error) {
    console.error("=================================");
  console.error("GET CSV CREATORS ERROR");
  console.error(error);
  console.error("=================================");

    res.status(500).json({
      success: false,
      message: error.message,
    });

  }
};

