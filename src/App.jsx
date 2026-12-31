
import React, { useState, useEffect, useRef } from "react";
import Portal from "./Portal.jsx";
import BrandLogo from "./components/BrandLogo.jsx";

import {
  Box,
  Container,
  Grid,
  Button,
  Card,
  CardContent,
  Typography,
  Stack,
} from "@mui/material";

import {
  CurrencyRupee,
  TrendingUp,
  ArrowForward,
} from "@mui/icons-material";

import GoldImage from "./assets/GoldH.png";
import DiamondImage from "./assets/Silver.png";
import OneGramGoldImage from "./assets/1Gmgold.png";


const TROY_OUNCE_GRAMS = 31.1034768;
const KALYAN_GOLD_RATE = {
  gold24k: 12529,
  gold22k: 11485,
  publishedDate: "30 December 2026",
  sourceUrl: "https://store.kalyanjewellers.net/kalyan-jewellers-store-kuniyamuthur-coimbatore/1713/gold-rate/en",
};
function formatRate(value) {
  if (!Number.isFinite(value) || value <= 0) return "—";
  return `₹${Math.round(value).toLocaleString("en-IN")}`;
}
function readSpotPrice(payload) {
  const value = Number(payload?.price ?? payload?.pricePerOunce ?? payload?.value);
  if (!Number.isFinite(value) || value <= 0) throw new Error("Invalid market price received.");
  return value;
}

// Reusable Rate Card Component
function RateCard({ title, price, description, color, background }) {
  return (
    <Card
      elevation={3}
      sx={{
        height: "100%",
        bgcolor: background,
        borderRadius: 3,
        border: `1px solid ${color}`,
        transition: "0.3s",
        "&:hover": {
          transform: { xs: "none", md: "translateY(-5px)" },
          boxShadow: 6,
        },
      }}
    >
      <CardContent
        sx={{
          textAlign: "center",
          py: { xs: 2, sm: 2.5, md: 3 },
          px: { xs: 1, sm: 2 },
        }}
      >
        <CurrencyRupee
          sx={{
            fontSize: { xs: 27, sm: 32, md: 35 },
            color: color,
          }}
        />

        <Typography
          fontWeight={700}
          sx={{
            fontSize: { xs: "0.85rem", sm: "1rem" },
            mt: 0.5,
          }}
        >
          {title}
        </Typography>

        <Typography
          fontWeight={800}
          sx={{
            color: color,
            fontSize: {
              xs: "1.3rem",
              sm: "1.7rem",
              md: "2rem",
            },
            my: 1,
            overflowWrap: "anywhere",
          }}
        >
          {price}
        </Typography>

        <Typography
          variant="caption"
          color="text.secondary"
          sx={{
            fontSize: { xs: "0.7rem", sm: "0.8rem" },
          }}
        >
          {description}
        </Typography>
      </CardContent>
    </Card>
  );
}

export default function App() {
  // Active banner state
  const [activeBanner, setActiveBanner] = useState("gold");
  const [metalRates, setMetalRates] = useState({ gold24k: KALYAN_GOLD_RATE.gold24k, gold22k: KALYAN_GOLD_RATE.gold22k });
  const [ratesError, setRatesError] = useState("");
  const [ratesUpdatedAt, setRatesUpdatedAt] = useState(null);

  // Read-only market data; this does not access customer accounts or payment records.
  useEffect(() => {
    let cancelled = false;
    async function refreshMetalRates() {
      try {
        const silverResponse = await fetch("https://api.gold-api.com/price/XAG/INR", { cache: "no-store" });
        if (!silverResponse.ok) throw new Error("Live silver market rate is temporarily unavailable.");
        const silverData = await silverResponse.json();
        const silverPerGram = readSpotPrice(silverData) / TROY_OUNCE_GRAMS;
        if (!cancelled) {
          setMetalRates({
            gold24k: KALYAN_GOLD_RATE.gold24k,
            gold22k: KALYAN_GOLD_RATE.gold22k,
            silver1g: silverPerGram, silver10g: silverPerGram * 10,
            silver100g: silverPerGram * 100, silver1kg: silverPerGram * 1000
          });
          setRatesUpdatedAt(new Date());
          setRatesError("");
        }
      } catch (error) {
        if (!cancelled) setRatesError(error.message || "Unable to load live metal rates.");
      }
    }
    refreshMetalRates();
    const timer = window.setInterval(refreshMetalRates, 30 * 60 * 1000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, []);

  // Banner reference
  const bannerRef = useRef(null);

  const firstRender = useRef(true);

  // Scroll when banner changes
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }

    bannerRef.current?.scrollIntoView({
      behavior: "smooth",
      block: "center",
    });
  }, [activeBanner]);

  // Banner details
  const bannerDetails = {
    gold: {
      image: GoldImage,
      alt: "Gold for All",
    },
    diamond: {
      image: DiamondImage,
      alt: "Silver Jewellery",
    },
    onegram: {
      image: OneGramGoldImage,
      alt: "One Gram Gold",
    },
  };

  return (
    <>
    <Box
      id="gold"
      sx={{
        bgcolor: "#FFF5D6",
        minHeight: "100vh",
        py: { xs: 2, sm: 3, md: 4 },
        px: { xs: 1, sm: 2 },
        overflow: "hidden",
      }}
    >
      <Container maxWidth="xl">

        {/* SG SMART GOLD INVESTING HEADER */}
        <Box sx={{
          display: "flex",
          justifyContent: "center",
          alignItems: "center",
          py: 2,
          mb: 3,
          background: "#003B20",
          border: "2px solid #D9A928",
          borderRadius: 3
        }}>
          <BrandLogo size="normal" />
        </Box>

        {/* DAILY GOLD RATE SECTION */}

        <Box sx={{ mb: { xs: 3, md: 5 } }}>

          <Typography
            variant="h5"
            fontWeight={800}
            textAlign="center"
            sx={{
              color: "#805400",
              mb: 1,
              fontSize: {
                xs: "1.35rem",
                sm: "1.6rem",
                md: "2rem",
              },
            }}
          >
            Kalyan Jewellers Gold Rate
          </Typography>

          <Typography
            textAlign="center"
            color="text.secondary"
            sx={{
              mb: { xs: 2, md: 3 },
              fontSize: { xs: "0.8rem", sm: "1rem" },
            }}
          >
            Coimbatore | Official rate published: {KALYAN_GOLD_RATE.publishedDate}
          </Typography>

          <Grid container spacing={{ xs: 1.5, sm: 2, md: 3 }}>

            {/* 24K GOLD */}

            <Grid size={{ xs: 12, sm: 6 }}>
              <RateCard
                title="24K Gold (1 Gram)"
                price={metalRates ? formatRate(metalRates.gold24k) : ratesError ? "Unavailable" : "Loading…"}
                description="99.9% Pure Gold"
                color="#9B6500"
                background="#FFF3D1"
              />
            </Grid>

            {/* 22K GOLD */}

            <Grid size={{ xs: 12, sm: 6 }}>
              <Card
                elevation={3}
                sx={{
                  height: "100%",
                  bgcolor: "#FFF3D1",
                  borderRadius: 3,
                  border: "1px solid #E4BC61",
                }}
              >
                <CardContent
                  sx={{
                    textAlign: "center",
                    py: { xs: 2, sm: 2.5, md: 3 },
                  }}
                >
                  <TrendingUp
                    sx={{
                      fontSize: { xs: 27, sm: 32, md: 35 },
                      color: "#9B6500",
                    }}
                  />

                  <Typography fontWeight={700}>
                    22K Gold (1 Gram)
                  </Typography>

                  <Typography
                    fontWeight={800}
                    sx={{
                      color: "#9B6500",
                      fontSize: {
                        xs: "1.5rem",
                        sm: "1.8rem",
                        md: "2rem",
                      },
                      my: 1,
                    }}
                  >
                    {metalRates ? formatRate(metalRates.gold22k) : ratesError ? "Unavailable" : "Loading…"}
                  </Typography>

                  <Typography variant="body2" color="text.secondary">
                    91.6% Pure Gold
                  </Typography>
                </CardContent>
              </Card>
            </Grid>

          </Grid>

          <Typography
            variant="caption"
            display="block"
            textAlign="center"
            sx={{ mt: 2, color: "text.secondary" }}
          >
            * Source: <a href={KALYAN_GOLD_RATE.sourceUrl} target="_blank" rel="noreferrer" style={{ color: "inherit", textDecoration: "underline" }}>Kalyan Jewellers – Kuniyamuthur, Coimbatore (official rate page)</a>. Latest date shown on the source page; GST and making charges extra.
          </Typography>

        </Box>

        {/* DAILY SILVER RATE SECTION */}

        <Box sx={{ mb: { xs: 3, md: 5 } }}>

          <Typography
            variant="h5"
            fontWeight={800}
            textAlign="center"
            sx={{
              color: "#475569",
              mb: 1,
              fontSize: {
                xs: "1.35rem",
                sm: "1.6rem",
                md: "2rem",
              },
            }}
          >
            Today's Silver Rate
          </Typography>

          <Typography
            textAlign="center"
            color="text.secondary"
            sx={{ mb: { xs: 2, md: 3 } }}
          >
            Coimbatore | Live indicative spot-based rate
          </Typography>

          <Grid container spacing={{ xs: 1.5, sm: 2, md: 3 }}>

            {/* SILVER 1 GRAM */}

            <Grid size={{ xs: 6, sm: 6, md: 3 }}>
              <RateCard
                title="Silver (1 Gram)"
                price={metalRates ? formatRate(metalRates.silver1g) : ratesError ? "Unavailable" : "Loading…"}
                description="Per Gram"
                color="#475569"
                background="#EEF1F5"
              />
            </Grid>

            {/* SILVER 10 GRAM */}

            <Grid size={{ xs: 6, sm: 6, md: 3 }}>
              <RateCard
                title="Silver (10 Gram)"
                price={metalRates ? formatRate(metalRates.silver10g) : ratesError ? "Unavailable" : "Loading…"}
                description="Per 10 Grams"
                color="#475569"
                background="#EEF1F5"
              />
            </Grid>

            {/* SILVER 100 GRAM */}

            <Grid size={{ xs: 6, sm: 6, md: 3 }}>
              <RateCard
                title="Silver (100 Gram)"
                price={metalRates ? formatRate(metalRates.silver100g) : ratesError ? "Unavailable" : "Loading…"}
                description="Per 100 Grams"
                color="#475569"
                background="#EEF1F5"
              />
            </Grid>

            {/* SILVER 1 KG */}

            <Grid size={{ xs: 6, sm: 6, md: 3 }}>
              <RateCard
                title="Silver (1 KG)"
                price={metalRates ? formatRate(metalRates.silver1kg) : ratesError ? "Unavailable" : "Loading…"}
                description="Per Kilogram"
                color="#475569"
                background="#EEF1F5"
              />
            </Grid>

          </Grid>

          <Typography
            variant="caption"
            display="block"
            textAlign="center"
            sx={{ mt: 2, color: "text.secondary" }}
          >
            * Silver uses a separate live spot-price feed, not Kalyan Jewellers. Local jeweller premiums, GST and making charges may differ.
          </Typography>
          <Typography variant="caption" display="block" textAlign="center" sx={{ mt: 1, color: ratesError ? "error.main" : "text.secondary" }}>
            {ratesError ? ratesError : ratesUpdatedAt ? `Market data refreshed: ${ratesUpdatedAt.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata" })} IST` : "Fetching live market rates…"}
          </Typography>

        </Box>

        {/* NAVIGATION BUTTONS */}

        <Grid
          container
          spacing={2}
          sx={{ mb: { xs: 2, md: 3 } }}
        >

          {/* GOLD BUTTON */}

          <Grid size={{ xs: 6, sm: 4 }}>
            <Button
              fullWidth
              variant="contained"
              onClick={() => setActiveBanner("gold")}
              sx={{
                bgcolor: "#9B6500",
                fontWeight: 700,
                py: { xs: 1.2, sm: 1.5 },
                fontSize: { xs: "0.8rem", sm: "1rem" },
                borderRadius: 2,
                textTransform: "none",
                "&:hover": {
                  bgcolor: "#D49A18",
                },
              }}
            >
              Gold for All
            </Button>
          </Grid>

          {/* SILVER BUTTON */}

          <Grid size={{ xs: 6, sm: 4 }}>
            <Button
              fullWidth
              variant="contained"
              onClick={() => setActiveBanner("diamond")}
              sx={{
                bgcolor: "#9B6500",
                fontWeight: 700,
                py: { xs: 1.2, sm: 1.5 },
                fontSize: { xs: "0.8rem", sm: "1rem" },
                borderRadius: 2,
                textTransform: "none",
                "&:hover": {
                  bgcolor: "#D49A18",
                },
              }}
            >
              Silver
            </Button>
          </Grid>

          {/* 1GM GOLD BUTTON */}

          <Grid
            size={{ xs: 12, sm: 4 }}
            sx={{
              display: "flex",
              justifyContent: "center",
            }}
          >
            <Button
              fullWidth
              variant="contained"
              endIcon={<ArrowForward />}
              onClick={() => setActiveBanner("onegram")}
              sx={{
                bgcolor: "#9B6500",
                color: "white",
                fontWeight: 800,
                fontSize: {
                  xs: "0.95rem",
                  sm: "1rem",
                  md: "1.1rem",
                },
                px: { xs: 2, sm: 3, md: 4 },
                py: { xs: 1.2, sm: 1.5, md: 1.8 },
                borderRadius: 3,
                textTransform: "none",
                boxShadow: "0 5px 15px rgba(155,101,0,0.3)",
                "&:hover": {
                  bgcolor: "#D49A18",
                  transform: { xs: "none", md: "translateY(-3px)" },
                },
                transition: "0.3s",
              }}
            >
              1gm Gold
            </Button>
          </Grid>

        </Grid>

        {/* DYNAMIC BANNER */}

        <Box
          ref={bannerRef}
          sx={{
            width: "100%",
            maxWidth: 1100,
            mx: "auto",
            borderRadius: { xs: 1, sm: 2, md: 3 },
            overflow: "hidden",
            scrollMarginTop: "100px",
          }}
        >

          {/* DYNAMIC IMAGE */}

          <Box
            component="img"
            src={bannerDetails[activeBanner].image}
            alt={bannerDetails[activeBanner].alt}
            sx={{
              width: "100%",
              height: "auto",
              display: "block",
              objectFit: "contain",
              borderRadius: { xs: 1, sm: 2, md: 3 },
              boxShadow: "0 5px 20px rgba(0,0,0,0.12)",
            }}
          />

          {/* START INVESTING BUTTON */}

          <Box
            sx={{
              display: "flex",
              justifyContent: "center",
              mt: { xs: 2, sm: 3 },
              mb: 2,
            }}
          >
            <Button
              fullWidth
              variant="contained"
              onClick={() => setActiveBanner("onegram")}
              endIcon={<ArrowForward />}
              sx={{
                maxWidth: { xs: "100%", sm: 350 },
                bgcolor: "#9B6500",
                fontWeight: 700,
                py: { xs: 1.3, sm: 1.6 },
                fontSize: { xs: "0.9rem", sm: "1rem" },
                borderRadius: 2,
                textTransform: "none",
                "&:hover": {
                  bgcolor: "#D49A18",
                },
              }}
            >
              Start Investing
            </Button>
          </Box>

        </Box>

      </Container>
    </Box>
    <Portal />
    </>
  );
}


