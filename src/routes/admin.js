import express from "express";
import mongoose from "mongoose";
import AdminUser, { createSessionToken, hashToken } from "../models/AdminUser.js";
import BlogPost from "../models/BlogPost.js";
import BrandRegistration from "../models/BrandRegistration.js";
import InfluencerRegistration from "../models/InfluencerRegistration.js";
import Testimonial from "../models/Testimonial.js";
import Job from "../models/Job.js";
import JobApplication from "../models/JobApplication.js";
import BrandTicket, { ticketStatuses } from "../models/BrandTicket.js";
import { sendApplicationStatusEmail } from "../services/sendgrid.js";
import { requireAdmin } from "../middleware/adminAuth.js";
import CSVUploadReport from "../models/CSVUploadReport.js";
import AdminLoginHistory from "../models/AdminLoginHistory.js";
import BrandTicketCreator from "../models/BrandTicketCreator.js";
import CsvCreator from "../models/CsvCreator.js";
import Campaign from "../models/Campaign.js";
const router = express.Router();
const generateInfluencerCode = async () => {
  const lastInfluencer = await InfluencerRegistration.findOne({
    InflunexaUserId: { $regex: /^\d+$/ },
  })
    .sort({ InflunexaUserId: -1 })
    .select("InflunexaUserId")
    .lean();

  let nextCode = 100001;

  if (lastInfluencer?.InflunexaUserId) {
    const lastCode = Number(lastInfluencer.InflunexaUserId);

    if (Number.isFinite(lastCode)) {
      nextCode = lastCode + 1;
    }
  }

  return String(nextCode);
};
const MAX_REGISTRATION_PAGE_SIZE = 100;

function escapeRegex(value = "") {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function paginationFromQuery(query, prefix) {
  const page = Math.max(Number.parseInt(query[`${prefix}Page`], 10) || 1, 1);
  const requestedLimit = Number.parseInt(query[`${prefix}Limit`] || query.limit, 10) || 25;
  const limit = Math.min(Math.max(requestedLimit, 10), MAX_REGISTRATION_PAGE_SIZE);

  return { limit, page, skip: (page - 1) * limit };
}

function decodeCursor(value) {
  if (!value) return null;
  try {
    const { createdAt, id } = JSON.parse(Buffer.from(String(value), "base64url").toString("utf8"));
    if (!createdAt || !id || Number.isNaN(new Date(createdAt).getTime())) return null;
    return { createdAt: new Date(createdAt), id };
  } catch {
    return null;
  }
}

function encodeCursor(record) {
  return Buffer.from(JSON.stringify({ createdAt: record.createdAt, id: String(record._id) })).toString("base64url");
}

function dateRangeFilter(query, field = "createdAt") {
  const range = {};
  if (query.from) {
    const from = new Date(query.from);
    if (!Number.isNaN(from.getTime())) range.$gte = from;
  }
  if (query.to) {
    const to = new Date(query.to);
    if (!Number.isNaN(to.getTime())) {
      to.setHours(23, 59, 59, 999);
      range.$lte = to;
    }
  }
  return Object.keys(range).length ? { [field]: range } : {};
}


const multiSelectValues = (value) => {
  if (!value) return [];

  const values = Array.isArray(value)
    ? value
    : String(value).split(",");

  return [...new Set(
    values
      .map((item) => String(item).trim())
      .filter(Boolean)
  )];
};

const valuesFilter = (value, field) => {
  const values = multiSelectValues(value);

  if (!values.length) return {};

  return {
    [field]: { $in: values },
  };
};

function numericRangeFilter(minValue, maxValue, field) {
  const range = {};
  const min = Number(minValue);
  const max = Number(maxValue);
  if (Number.isFinite(min) && min >= 0) range.$gte = min;
  if (Number.isFinite(max) && max >= 0) range.$lte = max;
  return Object.keys(range).length ? { [field]: range } : {};
}

function buildSearchFilter(search, fields) {
  const trimmedSearch = String(search || "").trim();

  if (!trimmedSearch) {
    return {};
  }

  const regex = new RegExp(escapeRegex(trimmedSearch), "i");
  return { $or: fields.map((field) => ({ [field]: regex })) };
}

function buildStatusFilter(status, aliases = {}) {
  const trimmedStatus = String(status || "").trim();

  if (!trimmedStatus) {
    return {};
  }

  const statuses = aliases[trimmedStatus] || [trimmedStatus];
  return { status: { $in: statuses } };
}

function pageMeta({ limit, page }, total) {
  return {
    limit,
    page,
    total,
    totalPages: Math.max(Math.ceil(total / limit), 1),
  };
}

function publicUser(user) {
  return {
    _id: user._id,
    name: user.name,
    email: user.email,
    role: user.role,
    status: user.status,
    lastLoginAt: user.lastLoginAt,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

function canManageUsers(user) {
  return user?.role === "owner" || user?.role === "admin";
}

router.post("/login", async (req, res, next) => {
  const adminToken = process.env.ADMIN_TOKEN;
  const { email, password } = req.body;

  if (!adminToken) {
    return res.status(500).json({ message: "ADMIN_TOKEN is not configured." });
  }

  if (!password) {
    return res.status(400).json({ message: "Password is required." });
  }

  try {
    const userCount = await AdminUser.countDocuments();

    if (userCount === 0 && password === adminToken) {
      const bootstrapEmail = (email || process.env.ADMIN_EMAIL || "owner@influnexa.local").toLowerCase();
      const user = new AdminUser({
        name: "Owner",
        email: bootstrapEmail,
        role: "owner",
        status: "active",
      });
      user.setPassword(password);

   const token = createSessionToken();
user.sessionTokenHash = hashToken(token);
user.lastLoginAt = new Date();

await user.save();

// Record every login
AdminLoginHistory.create({
  adminUser: user._id,
  action: "login",
}).catch((error) => {
  console.error("LOGIN HISTORY ERROR:", error);
});

return res.json({
  message: "Login successful.",
  token,
  user: publicUser(user),
});
    }

    if (!email) {
      return res.status(400).json({ message: "Email and password are required." });
    }

    const user = await AdminUser.findOne({ email: email.toLowerCase(), status: "active" });

    if (!user || !user.verifyPassword(password)) {
      return res.status(401).json({
        message:
          userCount === 0
            ? "First admin setup requires the ADMIN_TOKEN password from backend/.env."
            : "Invalid admin credentials. Use an existing admin email and password. ADMIN_TOKEN only creates the first owner when no admin users exist.",
      });
    }

    const token = createSessionToken();
user.sessionTokenHash = hashToken(token);
user.lastLoginAt = new Date();

await user.save();

// Record every login
await AdminLoginHistory.create({
  adminUser: user._id,
  action: "login",
});

return res.json({
  message: "Login successful.",
  token,
  user: publicUser(user),
});
  } catch (error) {
    return next(error);
  }
});

router.use(requireAdmin);
// LOGIN HISTORY

router.get("/users/:userId/login-history", async (req, res, next) => {
  try {
    const sevenDaysAgo = new Date(
      Date.now() - 7 * 24 * 60 * 60 * 1000
    );

    const history = await AdminLoginHistory.find({
      adminUser: req.params.userId,
      createdAt: {
        $gte: sevenDaysAgo,
      },
    })
      .sort({ createdAt: 1 })
      .lean();

    const historyWithDuration = [];

    let loginTime = null;

    for (const item of history) {
      if (item.action === "login") {
        loginTime = new Date(item.createdAt);

        historyWithDuration.push({
          ...item,
          duration: null,
          durationMinutes: null,
        });
      }

      if (item.action === "logout") {
        let durationMinutes = null;
        let duration = null;

        if (loginTime) {
          const logoutTime = new Date(item.createdAt);

          durationMinutes = Math.max(
            0,
            Math.round(
              (logoutTime.getTime() - loginTime.getTime()) / 60000
            )
          );

          const hours = Math.floor(durationMinutes / 60);
          const minutes = durationMinutes % 60;

          if (hours > 0 && minutes > 0) {
            duration = `${hours}h ${minutes}m`;
          } else if (hours > 0) {
            duration = `${hours}h`;
          } else {
            duration = `${minutes}m`;
          }
        }

        historyWithDuration.push({
          ...item,
          duration,
          durationMinutes,
        });

        loginTime = null;
      }
    }

    return res.json({
      success: true,
      history: historyWithDuration.reverse(),
    });
  } catch (error) {
    console.error("GET LOGIN HISTORY ERROR:", error);
    return next(error);
  }
});

router.post("/logout", async (req, res, next) => {
  try {
    // Bootstrap ADMIN_TOKEN access is not stored in AdminUser,
    // so there is no session to invalidate.
    if (!req.adminUser?._id) {
      return res.json({
        success: true,
        message: "Logged out successfully.",
      });
    }

    await AdminLoginHistory.create({
      adminUser: req.adminUser._id,
      action: "logout",
    });

    // Invalidate the current session token.
    req.adminUser.sessionTokenHash = undefined;
    await req.adminUser.save();

    return res.json({
      success: true,
      message: "Logged out successfully.",
    });
  } catch (error) {
    console.error("ADMIN LOGOUT ERROR:", error);
    return next(error);
  }
});


function followerRangeFilter(range) {
  if (!range) return {};

  const ranges = {
    "Under 1K": { $lt: 1000 },
    "1K - 10K": { $gte: 1000, $lte: 10000 },
    "10K - 50K": { $gte: 10000, $lte: 50000 },
    "50K - 100K": { $gte: 50000, $lte: 100000 },
    "100K - 500K": { $gte: 100000, $lte: 500000 },
    "500K - 1M": { $gte: 500000, $lte: 1000000 },
    "1M - 5M": { $gte: 1000000, $lte: 5000000 },
    "5M+": { $gte: 5000000 },
  };

  return ranges[range]
    ? { exactFollowers: ranges[range] }
    : {};
}
function getInfluencerTypeFilter(type) {
  const ranges = {
    "Nano Influencer": {
      exactFollowers: {
        $lt: 10000,
      },
    },

    "Micro Influencer": {
      exactFollowers: {
        $gte: 10000,
        $lt: 100000,
      },
    },

    "Macro Influencer": {
      exactFollowers: {
        $gte: 100000,
        $lt: 1000000,
      },
    },

    "Mega Influencer": {
      exactFollowers: {
        $gte: 1000000,
      },
    },
  };

  return ranges[type] || {};
}
function platformFilter(platform) {
  if (!platform) return {};

  const value = String(platform).trim().toLowerCase();

  if (value === "instagram") {
    return {
      $or: [
        {
          platform: {
            $regex: /^instagram$/i,
          },
        },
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
    };
  }

  if (value === "youtube" || value === "you tube") {
    return {
      $or: [
        {
          platform: {
            $regex: /^youtube$/i,
          },
        },
        {
          platform: {
            $regex: /^you\s*tube$/i,
          },
        },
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
    };
  }

  return {};
}




function buildInfluencerAgeFilter(age) {
  if (!age) return {};

  const selectedAges = String(age)
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  // Supports DD/MM/YYYY, DD/MM/YY and YYYY-MM-DD.
  const dobExpression = {
    $switch: {
      branches: [
        {
          // ISO date: YYYY-MM-DD
          case: {
            $regexMatch: {
              input: { $ifNull: ["$dateOfBirth", ""] },
              regex: /^\d{4}-\d{1,2}-\d{1,2}$/,
            },
          },
          then: {
            $dateFromString: {
              dateString: "$dateOfBirth",
              format: "%Y-%m-%d",
              onError: null,
              onNull: null,
            },
          },
        },
        {
          // Two-digit year: DD/MM/YY (assumes 20YY)
          case: {
            $regexMatch: {
              input: { $ifNull: ["$dateOfBirth", ""] },
              regex: /^\d{1,2}\/\d{1,2}\/\d{2}$/,
            },
          },
          then: {
            $dateFromString: {
              dateString: {
                $concat: [
                  {
                    $substrCP: [
                      "$dateOfBirth",
                      0,
                      {
                        $subtract: [
                          { $strLenCP: "$dateOfBirth" },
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
                          { $strLenCP: "$dateOfBirth" },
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
        },
      ],
      default: {
        $dateFromString: {
          dateString: { $ifNull: ["$dateOfBirth", ""] },
          format: "%d/%m/%Y",
          onError: null,
          onNull: null,
        },
      },
    },
  };

  const ageConditions = [];

  for (const ageRange of selectedAges) {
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
        continue;
    }

    // DOB must exist and be non-empty.
    const validDob = {
      dateOfBirth: { $exists: true, $nin: ["", null] },
    };

    // Age N means DOB is after the N+1-year cutoff
    // and on or before the N-year cutoff.
    const youngestDOB = new Date(today);
    youngestDOB.setFullYear(today.getFullYear() - minAge);

    const conditions = [
      validDob,
      { $expr: { $lte: [dobExpression, youngestDOB] } },
    ];

    if (maxAge !== undefined) {
      const oldestDOB = new Date(today);
      oldestDOB.setFullYear(today.getFullYear() - (maxAge + 1));
      oldestDOB.setDate(oldestDOB.getDate() + 1);

      conditions.push({
        $expr: { $gte: [dobExpression, oldestDOB] },
      });
    }

    ageConditions.push({ $and: conditions });
  }

  return ageConditions.length
    ? { $and: [{ $or: ageConditions }] }
    : {};
}


function customFollowersFilter(value) {
  const raw = String(value || "").trim().replace(/\s+/g, "");
  if (!raw) return {};

  const parse = (t) => {
    const m = String(t).toLowerCase().match(/^(\d+(?:\.\d+)?)([km])?$/);
    return m ? Math.round(Number(m[1]) * (m[2] === "k" ? 1e3 : m[2] === "m" ? 1e6 : 1)) : null;
  };

  const hasDash = raw.includes("-");
  const [a, b] = raw.split("-");
  const first = parse(a);
  const second = hasDash && b ? parse(b) : null;
  const followers = { $convert: { input: "$exactFollowers", to: "double", onError: 0, onNull: 0 } };

  let cond = null;
  if (first !== null) {
    if (!hasDash) cond = { $eq: [followers, first] };
    else if (!b) cond = { $gte: [followers, first] };
    else if (second !== null) cond = { $and: [{ $gte: [followers, Math.min(first, second)] }, { $lte: [followers, Math.max(first, second)] }] };
  }

  return cond ? { $expr: cond } : {};
}



function registrationFilter(query, type) {
  const isBrand = type === "brands";

  const aliases = isBrand
    ? {
        New: ["New", "new"],
        Contacted: ["Contacted", "contacted"],
        "Under Review": ["Under Review", "qualified"],
        Closed: ["Closed", "closed"],
      }
    : {};

  const facets = isBrand
    ? {
        // BRAND FILTERS
        ...valuesFilter(query.country, "country"),
        ...valuesFilter(query.industry, "industry"),
      }
    
    : {
        // INFLUENCER FILTERS
        ...valuesFilter(query.country, "country"),
        ...valuesFilter(query.state, "state"),
        ...valuesFilter(query.location, "city"),
...(multiSelectValues(query.qcStatus).length
  ? {
      qcStatus: {
        $in: [
          ...multiSelectValues(query.qcStatus),
          ...(multiSelectValues(query.qcStatus).includes("PENDING_QC")
            ? ["", null]
            : []),
        ],
      },
    }
  : {}),
        // Platform — supports multiple selections
        ...(multiSelectValues(
          query.whatAllPlatformsAreYouAvailableOn
        ).length
          ? {
              whatAllPlatformsAreYouAvailableOn: {
                $in: multiSelectValues(
                  query.whatAllPlatformsAreYouAvailableOn
                ),
              },
            }
          : {}),

        // Category
        ...valuesFilter(query.category, "categories"),

        // Language — supports multiple selections
        ...(multiSelectValues(query.language).length
          ? {
              languages: {
                $elemMatch: {
                  $in: multiSelectValues(query.language).map(
                    (value) => new RegExp(escapeRegex(value), "i")
                  ),
                },
              },
            }
          : {}),

        // Numeric follower limits
        ...numericRangeFilter(
          query.followerMin,
          query.followerMax,
          "exactFollowers"
        ),

        // Instagram follower range — supports multiple selections
        ...(multiSelectValues(query.followerRange).length
          ? {
              $or: multiSelectValues(query.followerRange)
                .map((range) => followerRangeFilter(range))
                .filter((item) => Object.keys(item).length > 0)
                .map((item) => item.exactFollowers)
                .map((range) => ({ exactFollowers: range })),
            }
          : {}),

        // Campaign Type
        ...valuesFilter(query.campaignType, "campaignType"),

        // Influencer Type
        ...(multiSelectValues(query.influencerType).length
          ? {
              $or: multiSelectValues(query.influencerType)
                .map((value) => getInfluencerTypeFilter(value))
                .filter((item) => Object.keys(item).length > 0),
            }
          : {}),

        // Instagram Average Views
        ...(multiSelectValues(query.instagramAverageViews).length
          ? {
              instagramAverageViews: {
                $in: multiSelectValues(query.instagramAverageViews)
                  .map(Number)
                  .filter(Number.isFinite),
              },
            }
          : {}),

        // Gender
        ...valuesFilter(query.gender, "gender"),

        // YouTube Subscriber Range
        ...valuesFilter(
          query.youtubeSubscribersRange,
          "youtubeSubscribersRange"
        ),

        // YouTube Average Views
        ...(multiSelectValues(query.youtubeAverageViews).length
          ? {
              youtubeAverageViews: {
                $in: multiSelectValues(query.youtubeAverageViews)
                  .map(Number)
                  .filter(Number.isFinite),
              },
            }
          : {}),

          // Campaign Name
...valuesFilter(query.campaignName, "campaignName"),

        // Age range
        ...buildInfluencerAgeFilter(query.age),
      };


  /*
   * GLOBAL SEARCH
   *
   * BRAND:
   *   Company Name
   *   Email
   *   Mobile Number
   *
   * INFLUENCER:
   *   Full Name
   *   Email
   *   Mobile Number
   */
  const searchValue = String(query.search || "").trim();

  const searchFilter = searchValue
    ? isBrand
      ? {
          $or: [
            {
              companyName: {
                $regex: escapeRegex(searchValue),
                $options: "i",
              },
            },
            {
              email: {
                $regex: escapeRegex(searchValue),
                $options: "i",
              },
            },
            {
              phone: {
                $regex: escapeRegex(searchValue),
                $options: "i",
              },
            },
          ],
        }
      : {
          $or: [
            {
              fullName: {
                $regex: escapeRegex(searchValue),
                $options: "i",
              },
            },
            {
              email: {
                $regex: escapeRegex(searchValue),
                $options: "i",
              },
            },
            {
              phoneNumber: {
                $regex: escapeRegex(searchValue),
                $options: "i",
              },
            },
          ],
        }
    : {};

  return {
    // Global Search
    ...searchFilter,

    // Status
    ...buildStatusFilter(query.status, aliases),

    // Country / Industry / Influencer filters
    ...facets,
     // Custom Instagram followers (influencers only)
    ...(!isBrand ? customFollowersFilter(query.customInstagramFollowers) : {}),

    // Date filter
    ...dateRangeFilter(query),
  };
}


router.get("/influencer-filter-options", async (req, res, next) => {
  try {
    const [
      cities,
      states,
      countries,
      categories,
      languages,
      platforms,
      campaignName,
       instagramAverageViews,
      genders,
      youtubeSubscribersRanges,
      youtubeAverageViews,
      dateOfBirths,
      
    
    ] = await Promise.all([
      InfluencerRegistration.distinct("city"),
      InfluencerRegistration.distinct("state"),
      InfluencerRegistration.distinct("country"),
      InfluencerRegistration.distinct("categories"),
      InfluencerRegistration.distinct("languages"),
      InfluencerRegistration.distinct("whatAllPlatformsAreYouAvailableOn"),
      InfluencerRegistration.distinct("campaignName"),
       // NEW: Instagram average views
      InfluencerRegistration.distinct("instagramAverageViews", {
        instagramAverageViews: { $gt: 0 },
        
      }),

      // NEW: Gender
      InfluencerRegistration.distinct("gender", {
        gender: { $nin: ["", null] },
      }),

      // NEW: YouTube subscriber range
      InfluencerRegistration.distinct("youtubeSubscribersRange", {
        youtubeSubscribersRange: { $nin: ["", null] },
      }),

      // NEW: YouTube average views
      InfluencerRegistration.distinct("youtubeAverageViews", {
        youtubeAverageViews: { $gt: 0 },
      }),

      // NEW: Birth dates for calculating ages
      InfluencerRegistration.find({
        dateOfBirth: { $nin: ["", null] },
      })
        .select("dateOfBirth")
        .lean(),
    ]);
  

    const cleanOptions = (values) =>
      [
        ...new Set(
          values
            .flat(Infinity)
            .filter((value) => typeof value === "string")
            .map((value) => value.trim())
            .filter(Boolean)
        ),
      ].sort((a, b) => a.localeCompare(b));
 // Calculate current age from dateOfBirth.
    const calculateAge = (dateOfBirth) => {
      if (!dateOfBirth) return null;

      const dob = new Date(dateOfBirth);

      if (Number.isNaN(dob.getTime())) return null;

      const today = new Date();
      let age = today.getFullYear() - dob.getFullYear();

      const birthdayNotReached =
        today.getMonth() < dob.getMonth() ||
        (today.getMonth() === dob.getMonth() &&
          today.getDate() < dob.getDate());

      if (birthdayNotReached) age--;

      return age >= 0 && age <= 120 ? age : null;
    };

    const ages = [
      ...new Set(
        dateOfBirths
          .map((item) => calculateAge(item.dateOfBirth))
          .filter((age) => age !== null)
      ),
    ].sort((a, b) => a - b);


    return res.json({
      success: true,
      options: {
        cities: cleanOptions(cities),
        states: cleanOptions(states),
        countries: cleanOptions(countries),
        categories: cleanOptions(categories),
        languages: cleanOptions(languages),
        platforms: cleanOptions(platforms),
        campaigns: cleanOptions(campaignName),
         // NEW OPTIONS
        instagramAverageViews: [
          ...new Set(
            instagramAverageViews
              .map(Number)
              .filter((value) => Number.isFinite(value) && value > 0)
          ),
        ].sort((a, b) => a - b),

        genders: cleanOptions(genders),

        ages,

        youtubeSubscribersRanges: cleanOptions(
          youtubeSubscribersRanges
        ),

        youtubeAverageViews: [
          ...new Set(
            youtubeAverageViews
              .map(Number)
              .filter((value) => Number.isFinite(value) && value > 0)
          ),
        ].sort((a, b) => a - b),
      
      },
    });
  } catch (error) {
    return next(error);
  }
});



router.get("/registrations/:type", async (req, res, next) => {
  const { type } = req.params;
  if (!["brands", "influencers"].includes(type)) return res.status(404).json({ message: "Registration type not found." });

  try {
    const Model = type === "brands" ? BrandRegistration : InfluencerRegistration;
    const filter = registrationFilter(req.query, type);
    const { limit } = paginationFromQuery(req.query, "");
    const cursor = decodeCursor(req.query.after);
    if (cursor) {
      filter.$and = [...(filter.$and || []), { $or: [
        { createdAt: { $lt: cursor.createdAt } },
        { createdAt: cursor.createdAt, _id: { $lt: cursor.id } },
      ] }];
    }

    const records = await Model.find(filter).sort({ createdAt: -1, _id: -1 }).limit(limit + 1).lean();
    const hasMore = records.length > limit;
    const items = hasMore ? records.slice(0, limit) : records;
    res.json({
      items,
      pagination: { limit, hasMore, nextCursor: hasMore ? encodeCursor(items[items.length - 1]) : null },
    });
  } catch (error) {
    next(error);
  }
});

router.get("/dashboard", async (req, res, next) => {
  try {
    const brandPage = paginationFromQuery(req.query, "brand");
    const influencerPage = paginationFromQuery(req.query, "influencer");
    const candidatePage = paginationFromQuery(req.query, "candidate");
    const brandFilter = {
      ...buildSearchFilter(req.query.brandSearch, [
        "companyName",
        "fullName",
        "email",
        "phone",
        "country",
        "industry",
        "productName",
      ]),
      ...buildStatusFilter(req.query.brandStatus, {
        New: ["New", "new"],
        Contacted: ["Contacted", "contacted"],
        "Under Review": ["Under Review", "qualified"],
        Closed: ["Closed", "closed"],
      }),
    };
    const influencerFilter = {
      ...buildSearchFilter(req.query.influencerSearch, [
     "fullName",
    "email",
    "phoneNumber",
    "country",
    "city",
    "whatAllPlatformsAreYouAvailableOn",
    "categories",
  
      ]),
        ...(req.query.campaignType
    ? {
        campaignType: req.query.campaignType,
      }
    : {}),

  ...(req.query.influencerType
    ? {
        influencerType: req.query.influencerType,
      }
    : {}),


      ...buildStatusFilter(req.query.influencerStatus),
       
    };


    const candidateFilter = {
      ...buildSearchFilter(req.query.candidateSearch, ["name", "email", "phone", "jobId", "jobTitle"]),
      ...buildStatusFilter(req.query.candidateStatus),
      ...(String(req.query.candidateJobId || "").trim() ? { jobId: new RegExp(`^${escapeRegex(req.query.candidateJobId.trim())}$`, "i") } : {}),
    };
// 
    const [
      brands,
      brandTotal,
      brandCount,
      newBrandCount,
      influencers,
      influencerTotal,
      influencerCount,
      newInfluencerCount,
      latestCSVReport,
      blogs,
      testimonials,
      users,
      jobs,
      applications,
      applicationTotal,
      applicationCount,
      brandStatusBreakdown,
      influencerStatusBreakdown,
      jobStatusBreakdown,
      applicationStatusBreakdown,
      tickets,
      ticketStatusBreakdown,
       latestJob,
  latestApplication,
  latestInfluencer,
  latestBrand,
  latestTicket,
       
    ] = await Promise.all([
      BrandRegistration.find(brandFilter).sort({ createdAt: -1 }).skip(brandPage.skip).limit(brandPage.limit).lean(),
      Object.keys(brandFilter).length ? BrandRegistration.countDocuments(brandFilter) : BrandRegistration.estimatedDocumentCount(),
      BrandRegistration.estimatedDocumentCount(),
      BrandRegistration.countDocuments({ status: { $in: ["New", "new"] } }),
      InfluencerRegistration.find(influencerFilter).sort({ createdAt: -1 }).skip(influencerPage.skip).limit(influencerPage.limit).lean(),
      Object.keys(influencerFilter).length ? InfluencerRegistration.countDocuments(influencerFilter) : InfluencerRegistration.estimatedDocumentCount(),
      InfluencerRegistration.estimatedDocumentCount(),
      InfluencerRegistration.countDocuments({ status: "new" }),
     CSVUploadReport.findOne()
  .sort({ createdAt: -1 })
  .lean(),
      BlogPost.find().sort({ publishedAt: -1, createdAt: -1 }).limit(200).lean(),
      Testimonial.find().sort({ createdAt: -1 }).limit(200).lean(),
      AdminUser.find().sort({ createdAt: -1 }).limit(200).lean(),
      Job.find().sort({ createdAt: -1 }).lean(),
      JobApplication.find(candidateFilter).sort({ createdAt: -1 }).skip(candidatePage.skip).limit(candidatePage.limit).lean(),
      Object.keys(candidateFilter).length ? JobApplication.countDocuments(candidateFilter) : JobApplication.estimatedDocumentCount(),
      JobApplication.estimatedDocumentCount(),
      BrandRegistration.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }, { $sort: { count: -1 } }]),
      InfluencerRegistration.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }, { $sort: { count: -1 } }]),
      Job.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }, { $sort: { count: -1 } }]),
      JobApplication.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }, { $sort: { count: -1 } }]),
      BrandTicket.find().sort({ updatedAt: -1 }).limit(200).lean(),
      BrandTicket.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }, { $sort: { count: -1 } }]),

        Job.findOne()
    .sort({ createdAt: -1 })
    .select("createdAt")
    .lean(),

  JobApplication.findOne()
    .sort({ createdAt: -1 })
    .select("createdAt")
    .lean(),

  InfluencerRegistration.findOne()
    .sort({ createdAt: -1, _id: -1 })
    .select("createdAt _id")
    .lean(),

  BrandRegistration.findOne()
    .sort({ createdAt: -1, _id: -1 })
    .select("createdAt _id")
    .lean(),

  BrandTicket.findOne()
    .sort({ createdAt: -1 })
    .select("createdAt")
    .lean(),
    ]);
    res.json({
      stats: {
        brands: brandCount,
        latestBrandDate: latestBrand?.createdAt || null,
        influencers: influencerCount,
        latestInfluencerDate: latestInfluencer?.createdAt || null,
       csvRecords: latestCSVReport?.totalRecords || 0,
         latestCsvUploadDate: latestCSVReport?.createdAt || null,
       latestCsvUploadDate: latestCSVReport?.createdAt || null,
        blogs: blogs.length,
        testimonials: testimonials.length,
        users: users.length,
        jobs: jobs.length,
        latestJobDate: latestJob?.createdAt || null,
        applications: applicationCount,
         latestApplicationDate: latestApplication?.createdAt || null,
        reviewApplications: await JobApplication.countDocuments({ status: "Review" }),
        newBrands: newBrandCount,
        newInfluencers: newInfluencerCount,
        publishedBlogs: blogs.filter((blog) => blog.status === "published").length,
        pendingTestimonials: testimonials.filter((testimonial) => testimonial.status === "pending").length,
        tickets: tickets.length,
        activeTickets: tickets.filter((ticket) => ticket.status === "Active").length,
         latestTicketDate: latestTicket?.createdAt || null,
      },
      pagination: {
        brands: pageMeta(brandPage, brandTotal),
        influencers: pageMeta(influencerPage, influencerTotal),
        applications: pageMeta(candidatePage, applicationTotal),
      },
      brands,
      influencers,
      blogs,
      testimonials,
      users: users.map(publicUser),
      jobs,
      applications,
      tickets,
      analytics: {
        brandStatuses: brandStatusBreakdown,
        influencerStatuses: influencerStatusBreakdown,
        jobStatuses: jobStatusBreakdown,
        applicationStatuses: applicationStatusBreakdown,
        ticketStatuses: ticketStatusBreakdown,
      },
      currentUser: req.adminUser?._id ? publicUser(req.adminUser) : req.adminUser,
    });
  } catch (error) {
    next(error);
  }
});

function ticketPayload(body) {
  const required = ["brandName", "campaignName"];
  if (required.some((field) => !String(body[field] || "").trim())) {
    return { error: "Brand name and campaign name are required." };
  }
  const number = (value) => Math.max(Number(value) || 0, 0);
  const metrics = body.metrics || {};
  return {
    value: {
      brandName: String(body.brandName).trim(), campaignName: String(body.campaignName).trim(),
      fullName: String(body.fullName || "").trim(), contactEmail: String(body.contactEmail || "").trim(),
      objective: String(body.objective || "").trim(), platforms: Array.isArray(body.platforms) ? body.platforms.filter(Boolean) : String(body.platforms || "").split(",").map((item) => item.trim()).filter(Boolean),
      startDate: body.startDate || undefined, endDate: body.endDate || undefined, budget: number(body.budget),
      currency: String(body.currency || "USD").trim(), status: ticketStatuses.includes(body.status) ? body.status : "Draft",
      notes: String(body.notes || "").trim(),
      metrics: Object.fromEntries(["creators", "posts", "reach", "impressions", "engagements", "clicks", "conversions", "spend"].map((key) => [key, number(metrics[key])])),
    },
  };
}


async function checkDuplicateTicketEmail(email, excludeId = null) {
  const normalizedEmail = String(email || "").trim().toLowerCase();

  if (!normalizedEmail) return false;

  const filter = {
    contactEmail: normalizedEmail,
  };

  if (excludeId) {
    filter._id = { $ne: excludeId };
  }

  return Boolean(await BrandTicket.exists(filter));
}

async function nextTicketNumber() {
  const latest = await BrandTicket.findOne({ ticketNumber: /^BT-\d{5}$/ }).sort({ ticketNumber: -1 }).select("ticketNumber").lean();
  return `BT-${String((Number.parseInt(latest?.ticketNumber?.slice(3) || "0", 10) + 1)).padStart(5, "0")}`;
}


router.get("/brand-tickets", async (req, res, next) => {
  try {
    const tickets = await BrandTicket.find()
      .sort({ updatedAt: -1 })
      .limit(200)
      .lean();

    return res.json({
      success: true,
      tickets,
    });
  } catch (error) {
    return next(error);
  }
});


router.post("/brand-tickets", async (req, res, next) => {
  try {
    const payload = ticketPayload(req.body);

    if (payload.error) {
      return res.status(400).json({ message: payload.error });
    }

      const duplicateEmail = await checkDuplicateTicketEmail(
      payload.value.contactEmail
    );

    if (duplicateEmail) {
      return res.status(409).json({
        message: "This email already has a brand ticket.",
      });
    }

    const loggedInUser = req.adminUser;

    const ticket = await BrandTicket.create({
      ...payload.value,
      ticketNumber: await nextTicketNumber(),
      createdByEmail:
        loggedInUser?.email ||
        req.body.createdByEmail ||
        "",
    });

    return res.status(201).json({ ticket });
  } catch (error) {
    return next(error);
  }
});





router.patch("/brand-tickets/:id", async (req, res, next) => {
  try {
    const payload = ticketPayload(req.body); if (payload.error) return res.status(400).json({ message: payload.error });

     const duplicateEmail = await checkDuplicateTicketEmail(
      payload.value.contactEmail,
      req.params.id
    );

    if (duplicateEmail) {
      return res.status(409).json({
        message: "This email already has a brand ticket.",
      });
    }
    const ticket = await BrandTicket.findByIdAndUpdate(req.params.id, payload.value, { new: true, runValidators: true });
    if (!ticket) return res.status(404).json({ message: "Brand ticket not found." });
    return res.json({ ticket });
  } catch (error) { return next(error); }
});

router.delete("/brand-tickets/:id", async (req, res, next) => {
  try { const ticket = await BrandTicket.findByIdAndDelete(req.params.id); if (!ticket) return res.status(404).json({ message: "Brand ticket not found." }); return res.json({ message: "Brand ticket deleted." }); } catch (error) { return next(error); }
});


router.post("/brand-ticket-creators", async (req, res, next) => {
  try {
    const { brandTicketId, creatorIds } = req.body;

    if (!brandTicketId || !creatorIds?.length) {
      return res.status(400).json({
        message: "Brand ticket and creators are required.",
      });
    }

    const assignment = await BrandTicketCreator.findOneAndUpdate(
      { brandTicketId },
      {
        $addToSet: {
          creatorIds: { $each: creatorIds },
        },
      },
      {
        upsert: true,
        new: true,
      }
    );

    return res.json({
      success: true,
      message: "Creators assigned successfully.",
      assignment,
    });
  } catch (error) {
    return next(error);
  }
});


router.get(
  "/brand-ticket-creators/:brandTicketId",
  async (req, res, next) => {
    try {
      const assignments = await BrandTicketCreator.find({
        brandTicketId: req.params.brandTicketId,
      })
        .populate("creatorIds")
        .lean();

      const creatorMap = new Map();
       const detailsMap = new Map();

      assignments.forEach((assignment) => {
        (assignment.creatorIds || []).forEach((creator) => {
          if (creator?._id) {
            creatorMap.set(
              String(creator._id),
              creator
            );
          }
        });

        (assignment.creatorDetails || []).forEach((detail) => {
          if (detail?.creatorId) {
            detailsMap.set(String(detail.creatorId), detail);
          }
        });
      });

      const creators = Array.from(creatorMap.values()).map((creator) => {
        const saved = detailsMap.get(String(creator._id));

        return {
          ...creator,
          assignedStatus: saved?.status || "Pending",
          readyToCampaign: saved?.readyToCampaign || "",
          commercial: saved?.commercial || "",
          quoteCommercial: saved?.quoteCommercial || "",
        };

        
      });

      return res.json({
        success: true,
        assignment: {
          brandTicketId: req.params.brandTicketId,
          creatorIds: creators,
        },
      });
    } catch (error) {
      return next(error);
    }
  }
);



router.put(
  "/brand-ticket-creators/:brandTicketId/creator/:creatorId",
  async (req, res, next) => {
    try {
      const { brandTicketId, creatorId } = req.params;
      const { status, readyToCampaign, commercial, quoteCommercial, } = req.body;

      const allowedStatus = [
        "",
        "Approved",
        "Rejected",
        "Pending",
        "On-Discussion",
      ];

      const allowedReadyStatus = ["", "Agreed", "Disagreed"];

      // Validate status values
      if (
        status !== undefined &&
        !allowedStatus.includes(status)
      ) {
        return res.status(400).json({
          success: false,
          message: "Invalid creator status.",
        });
      }

      if (
        readyToCampaign !== undefined &&
        !allowedReadyStatus.includes(readyToCampaign)
      ) {
        return res.status(400).json({
          success: false,
          message: "Invalid Ready to Campaign value.",
        });
      }

      // Confirm the creator is assigned to this ticket
      const assignment = await BrandTicketCreator.findOne({
        brandTicketId,
        creatorIds: creatorId,
      });

      if (!assignment) {
        return res.status(404).json({
          success: false,
          message: "Creator is not assigned to this brand ticket.",
        });
      }

      // Find the saved creator details
      let detail = assignment.creatorDetails.find(
        (item) =>
          String(item.creatorId) === String(creatorId)
      );

      // Create the details entry if it does not exist
      if (!detail) {
        assignment.creatorDetails.push({
          creatorId,
          status: "",
          readyToCampaign: "",
          commercial: "",
            quoteCommercial: "",
        });

        detail = assignment.creatorDetails[
          assignment.creatorDetails.length - 1
        ];
      }

      // Update only the fields sent by the frontend
      if (status !== undefined) {
        detail.status = status;
      }

      if (readyToCampaign !== undefined) {
        detail.readyToCampaign = readyToCampaign;
      }

      if (commercial !== undefined) {
        detail.commercial = String(commercial);
      }

      if (quoteCommercial !== undefined) {
  detail.quoteCommercial = String(quoteCommercial);
}

      // Persist changes to MongoDB
      await assignment.save();

      return res.status(200).json({
        success: true,
        message: "Creator details saved successfully.",
        creator: {
          creatorId: String(creatorId),
          status: detail.status,
          readyToCampaign: detail.readyToCampaign,
          commercial: detail.commercial,
          quoteCommercial: detail.quoteCommercial,
        },
      });
    } catch (error) {
      return next(error);
    }
  }
);


router.delete(
  "/brand-ticket-creators/:brandTicketId/creator/:creatorId",
  async (req, res) => {
    try {
      const { brandTicketId, creatorId } = req.params;

      if (
        !mongoose.isValidObjectId(brandTicketId) ||
        !mongoose.isValidObjectId(creatorId)
      ) {
        return res.status(400).json({
          message: "Invalid brand ticket or creator ID.",
        });
      }

      const assignment = await BrandTicketCreator.findOne({
        brandTicketId,
      });

      if (!assignment) {
        return res.status(404).json({
          message: "Assignment not found.",
        });
      }

      const creatorDetail = assignment.creatorDetails.find(
        (item) => String(item.creatorId) === creatorId
      );

      const creatorExistsInIds = assignment.creatorIds.some(
        (id) => String(id) === creatorId
      );

      if (!creatorDetail && !creatorExistsInIds) {
        return res.status(404).json({
          message: "Creator is not assigned to this brand ticket.",
        });
      }

      if (creatorDetail?.status === "Approved") {
        return res.status(400).json({
          message: "Approved creators cannot be deleted.",
        });
      }

      assignment.creatorIds = assignment.creatorIds.filter(
        (id) => String(id) !== creatorId
      );

      assignment.creatorDetails = assignment.creatorDetails.filter(
        (item) => String(item.creatorId) !== creatorId
      );

      await assignment.save();

      return res.status(200).json({
        message: "Creator removed from this brand ticket.",
      });
    } catch (error) {
      console.error("Delete assigned creator error:", error);

      return res.status(500).json({
        message: "Failed to remove creator assignment.",
        error: error.message,
      });
    }
  }
);



function jobPayload(body, { includeJobId = false } = {}) {
  const fields = ["title", "department", "type", "location", "experience", "summary", "description"];
  const missing = fields.filter((field) => !String(body[field] || "").trim());
  if (missing.length) return { error: "Please complete all required job fields." };
  const toArray = (value) => Array.isArray(value) ? value.filter(Boolean) : String(value || "").split("\n").map((item) => item.trim()).filter(Boolean);
  const value = { ...body, responsibilities: toArray(body.responsibilities), requirements: toArray(body.requirements) };
  if (includeJobId) value.jobId = body.jobId.trim().toUpperCase();
  else delete value.jobId;
  return { value };
}

async function nextJobId() {
  const latest = await Job.findOne({ jobId: /^INX-\d{5}$/ }).sort({ jobId: -1 }).select("jobId").lean();
  const lastNumber = Number.parseInt(latest?.jobId?.slice(4) || "0", 10);
  if (lastNumber >= 99999) throw new Error("Job ID limit reached.");
  return `INX-${String(lastNumber + 1).padStart(5, "0")}`;
}

router.post("/jobs", async (req, res, next) => {
  try { const payload = jobPayload(req.body); if (payload.error) return res.status(400).json({ message: payload.error }); let job; for (let attempt = 0; attempt < 3; attempt += 1) { try { job = await Job.create({ ...payload.value, jobId: await nextJobId() }); break; } catch (error) { if (error.code !== 11000 || attempt === 2) throw error; } } return res.status(201).json({ job }); } catch (error) { return next(error); }
});
router.patch("/jobs/:id", async (req, res, next) => {
  try { const payload = jobPayload(req.body); if (payload.error) return res.status(400).json({ message: payload.error }); const job = await Job.findByIdAndUpdate(req.params.id, payload.value, { new: true, runValidators: true }); if (!job) return res.status(404).json({ message: "Job not found." }); return res.json({ job }); } catch (error) { return next(error); }
});
router.delete("/jobs/:id", async (req, res, next) => { try { const job = await Job.findByIdAndDelete(req.params.id); if (!job) return res.status(404).json({ message: "Job not found." }); return res.json({ message: "Job deleted." }); } catch (error) { return next(error); } });
router.patch("/applications/:id/status", async (req, res, next) => {
  try {
    const application = await JobApplication.findById(req.params.id);
    if (!application) return res.status(404).json({ message: "Application not found." });

    const statusChanged = application.status !== req.body.status;
    application.status = req.body.status;
    await application.save();

    let email = { sent: false, skipped: true };
    if (statusChanged) {
      try {
        email = await sendApplicationStatusEmail(application);
      } catch (emailError) {
        console.error("Candidate status email failed:", emailError.message);
        email = { sent: false, skipped: false, reason: emailError.message };
      }
    }

    return res.json({ application, email });
  } catch (error) { return next(error); }
});

router.post("/users", async (req, res, next) => {
  if (!canManageUsers(req.adminUser)) {
    return res.status(403).json({ message: "You do not have permission to manage admin users." });
  }

  try {
    const { name, email, password, role = "admin", status = "active" } = req.body;

    if (!name || !email || !password) {
      return res.status(400).json({ message: "Name, email, and password are required." });
    }

    if (password.length < 8) {
      return res.status(400).json({ message: "Password must be at least 8 characters." });
    }

    if (role === "owner" && req.adminUser?.role !== "owner") {
      return res.status(403).json({ message: "Only the owner can create another owner account." });
    }

    const user = new AdminUser({ name, email, role, status });
    user.setPassword(password);
    await user.save();

    res.status(201).json({
      message: "Admin user created successfully.",
      user: publicUser(user),
    });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({ message: "An admin user with this email already exists." });
    }

    return next(error);
  }
});

router.get("/users", async (req, res, next) => {
  try {
    const users = await AdminUser.find({
      status: "active",
    })
      .select("_id name email role status lastLoginAt")
      .sort({ name: 1 })
      .lean();

    return res.json({
      success: true,
      data: users,
    });
  } catch (error) {
    console.error("GET ADMIN USERS ERROR:", error);
    return next(error);
  }
});

router.patch("/users/me/password", async (req, res, next) => {
  try {
    if (!req.adminUser?._id) {
      return res.status(403).json({ message: "Bootstrap access cannot change a user password." });
    }

    const { currentPassword, password } = req.body;

    if (!currentPassword || !password) {
      return res.status(400).json({ message: "Current password and new password are required." });
    }

    if (password.length < 8) {
      return res.status(400).json({ message: "Password must be at least 8 characters." });
    }

    const user = await AdminUser.findById(req.adminUser._id);

    if (!user || user.status !== "active") {
      return res.status(404).json({ message: "Admin user not found." });
    }

    if (!user.verifyPassword(currentPassword)) {
      return res.status(401).json({ message: "Current password is incorrect." });
    }

    user.setPassword(password);
    await user.save();

    res.json({
      message: "Password updated successfully.",
      user: publicUser(user),
    });
  } catch (error) {
    next(error);
  }
});

router.patch("/users/:id", async (req, res, next) => {
  if (!canManageUsers(req.adminUser)) {
    return res.status(403).json({ message: "You do not have permission to manage admin users." });
  }

  try {
    const update = {};
    const allowedFields = ["name", "email", "role", "status"];

    allowedFields.forEach((field) => {
      if (req.body[field] !== undefined) {
        update[field] = req.body[field];
      }
    });

    const user = await AdminUser.findById(req.params.id);

    if (!user) {
      return res.status(404).json({ message: "Admin user not found." });
    }

     // Only admin and owner can change passwords of brand accounts.
    if (req.body.password !== undefined && req.body.password !== "") {
      if (user.role !== "brand") {
        return res.status(403).json({
          message: "You can only change passwords for brand accounts.",
        });
      }

      if (typeof req.body.password !== "string" ||
          req.body.password.trim().length < 8) {
        return res.status(400).json({
          message: "Password must be at least 8 characters.",
        });
      }

      user.setPassword(req.body.password);
    }

    // Preserve existing owner-account protections.
    if (user.role === "owner") {
      if (update.role && update.role !== "owner") {
        return res.status(403).json({
          message: "Owner access cannot be removed.",
        });
      }

      if (update.status && update.status !== "active") {
        return res.status(403).json({
          message: "Owner access cannot be disabled.",
        });
      }
    }

    if (user.role === "owner") {
      if (update.role && update.role !== "owner") {
        return res.status(403).json({ message: "Owner access cannot be removed." });
      }

      if (update.status && update.status !== "active") {
        return res.status(403).json({ message: "Owner access cannot be disabled." });
      }
    }

    if (update.role === "owner" && req.adminUser?.role !== "owner") {
      return res.status(403).json({ message: "Only the owner can assign owner access." });
    }

    Object.assign(user, update);

   
    await user.save();

    res.json({
      message: "Admin user updated successfully.",
      user: publicUser(user),
    });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({ message: "An admin user with this email already exists." });
    }

    return next(error);
  }
});

router.delete("/users/:id", async (req, res, next) => {
  if (!canManageUsers(req.adminUser)) {
    return res.status(403).json({ message: "You do not have permission to manage admin users." });
  }

  try {
    if (String(req.adminUser?._id) === req.params.id) {
      return res.status(400).json({ message: "You cannot delete your own admin account." });
    }

    const user = await AdminUser.findById(req.params.id);

    if (!user) {
      return res.status(404).json({ message: "Admin user not found." });
    }

    if (user.role === "owner") {
      return res.status(403).json({ message: "Owner access cannot be deleted." });
    }

    await user.deleteOne();

    res.json({ message: "Admin user deleted successfully." });
  } catch (error) {
    next(error);
  }
});




// Change password API for BRAND accounts only
router.patch("/brand/me/password", async (req, res, next) => {
  try {
    if (!req.adminUser?._id) {
      return res.status(403).json({
        message: "Authentication is required.",
      });
    }

    if (String(req.adminUser.role || "").toLowerCase() !== "brand") {
      return res.status(403).json({
        message: "Only brand accounts can use this API.",
      });
    }

    const { currentPassword, password } = req.body;

    if (!currentPassword || !password) {
      return res.status(400).json({
        message: "Current password and new password are required.",
      });
    }

    if (password.length < 8) {
      return res.status(400).json({
        message: "Password must be at least 8 characters.",
      });
    }

    const user = await AdminUser.findById(req.adminUser._id);

    if (
      !user ||
      user.status !== "active" ||
      String(user.role || "").toLowerCase() !== "brand"
    ) {
      return res.status(404).json({
        message: "Active brand account not found.",
      });
    }

    if (!user.verifyPassword(currentPassword)) {
      return res.status(401).json({
        message: "Current password is incorrect.",
      });
    }

    user.setPassword(password);
    await user.save();

    return res.json({
      message: "Brand password updated successfully.",
      user: publicUser(user),
    });
  } catch (error) {
    return next(error);
  }
});



router.patch("/brands/:id/status", async (req, res, next) => {
  try {
    const brand = await BrandRegistration.findByIdAndUpdate(
      req.params.id,
      { status: req.body.status },
      { new: true, runValidators: true }
    );

    if (!brand) {
      return res.status(404).json({ message: "Brand registration not found." });
    }

    res.json({ message: "Brand status updated.", brand });
  } catch (error) {
    next(error);
  }
});


const allowedQCStatuses = [
  "PENDING_QC",
  "IN_PROGRESS",
  "VERIFIED",
  "NEEDS_CORRECTION",
  "REJECTED",
  "NEEDS_UPDATE",
  "ON_HOLD",
];

const qcRemarkRequiredStatuses = [
  "NEEDS_CORRECTION",
  "REJECTED",
  "NEEDS_UPDATE",
  "ON_HOLD",
];

router.patch("/influencers/:id/qc", async (req, res, next) => {
  try {
    const { qcStatus, qcRemark = "" } = req.body;

    if (!allowedQCStatuses.includes(qcStatus)) {
      return res.status(400).json({
        success: false,
        message: "Invalid QC status.",
      });
    }

    const remark = String(qcRemark).trim();

    if (
      qcRemarkRequiredStatuses.includes(qcStatus) &&
      !remark
    ) {
      return res.status(400).json({
        success: false,
        message: "A remark is required for this QC status.",
      });
    }

    const influencer = await InfluencerRegistration.findById(
      req.params.id
    );

    if (!influencer) {
      return res.status(404).json({
        success: false,
        message: "Influencer registration not found.",
      });
    }

    influencer.qcStatus = qcStatus;
    influencer.qcRemark = remark;
    influencer.qcCheckedBy =
      req.adminUser?.name ||
      req.adminUser?.email ||
      "Admin";

    // Update Last Updated only when QC becomes VERIFIED.
    if (qcStatus === "VERIFIED") {
      influencer.qcLastUpdatedAt = new Date();
    }

    await influencer.save();

    return res.json({
      success: true,
      message: "Influencer QC status updated successfully.",
      influencer,
    });
  } catch (error) {
    return next(error);
  }
});
router.patch("/influencers/:id/performance-rating", async (req, res, next) => {
  try {
    const raw = req.body.performanceRating;
    const rating = raw === null || raw === "" || raw === undefined ? null : Number(raw);

    if (rating !== null && (!Number.isInteger(rating) || rating < 1 || rating > 10)) {
      return res.status(400).json({ success: false, message: "Rating must be between 1 and 10." });
    }

    const influencer = await InfluencerRegistration.findByIdAndUpdate(
      req.params.id,
      { performanceRating: rating },
      { new: true }
    );

    if (!influencer) return res.status(404).json({ success: false, message: "Influencer registration not found." });
    return res.json({ success: true, influencer });
  } catch (error) {
    return next(error);
  }
});

router.patch("/influencers/:id/status", async (req, res, next) => {
  try {
    
    const influencer = await InfluencerRegistration.findByIdAndUpdate(
      req.params.id,
      { status: req.body.status },
      { new: true, runValidators: true }
    );

    if (!influencer) {
      return res.status(404).json({ message: "Influencer registration not found." });
    }

    res.json({ message: "Influencer status updated.", influencer });
  } catch (error) {
    next(error);
  }
});

router.patch("/testimonials/:id/status", async (req, res, next) => {
  try {
    const update = { $set: { status: req.body.status }, $unset: {} };

    if (req.body.status === "approved") {
      update.$set.approvedAt = new Date();
    }

    if (req.body.status !== "approved") {
      update.$unset.approvedAt = "";
    }

    if (Object.keys(update.$unset).length === 0) {
      delete update.$unset;
    }

    const testimonial = await Testimonial.findByIdAndUpdate(req.params.id, update, {
      new: true,
      runValidators: true,
    });

    if (!testimonial) {
      return res.status(404).json({ message: "Testimonial not found." });
    }

    res.json({ message: "Testimonial status updated.", testimonial });
  } catch (error) {
    next(error);
  }
});

// Save a campaign
router.post("/campaigns", async (req, res) => {
  try {
    const { name, description, link } = req.body;

    if (!name?.trim() || !link?.trim()) {
      return res.status(400).json({
        message: "Campaign name and link are required",
      });
    }

    const campaign = await Campaign.create({
      name: name.trim(),
      description: description?.trim() || "",
      link: link.trim(),
    });

    return res.status(201).json(campaign);
  } catch (error) {
    console.error("SAVE CAMPAIGN ERROR:", error);

    return res.status(500).json({
      message: "Failed to save campaign",
    });
  }
});

// Get all saved campaigns
router.get("/campaigns", async (req, res) => {
  try {
    const campaigns = await Campaign.find()
      .sort({ createdAt: -1 })
      .lean();

    return res.json(campaigns);
  } catch (error) {
    console.error("GET CAMPAIGNS ERROR:", error);

    return res.status(500).json({
      message: "Failed to fetch campaigns",
    });
  }
});

router.delete("/testimonials/:id", async (req, res, next) => {
  try {
    const testimonial = await Testimonial.findById(req.params.id);

    if (!testimonial) {
      return res.status(404).json({ message: "Testimonial not found." });
    }

    await testimonial.deleteOne();

    res.json({ message: "Testimonial deleted successfully." });
  } catch (error) {
    next(error);
  }
});



router.delete("/campaigns/:id", async (req, res, next) => {
  try {
    const campaign = await Campaign.findById(req.params.id);

    if (!campaign) {
      return res.status(404).json({
        message: "Campaign not found.",
      });
    }

    await campaign.deleteOne();

    return res.json({
      message: "Campaign deleted successfully.",
    });
  } catch (error) {
    next(error);
  }
});


export default router;
