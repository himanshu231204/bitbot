import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Bar } from "./bar/Bar";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("missing #root");
createRoot(root).render(
  <StrictMode>
    <Bar />
  </StrictMode>,
);
