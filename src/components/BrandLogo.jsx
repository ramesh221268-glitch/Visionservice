import React from "react";
import "./BrandLogo.css";

export default function BrandLogo({ size = "normal", showName = true }) {
  return (
    <div className={`sg-brand sg-brand-${size}`}>
      <img
        src={`${import.meta.env.BASE_URL}sg-logo.svg`}
        alt="SG Smart Gold Investing"
        className="sg-brand-logo"
      />

      {showName && (
        <div className="sg-brand-name">
          <div>Smart Gold Investing</div>
          <small>GOLD • SILVER • GOLD SAVINGS</small>
        </div>
      )}
    </div>
  );
}


