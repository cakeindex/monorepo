import type { Metadata } from "next";
import { VotingScreen } from "@/features/voting/voting-screen";

export const metadata: Metadata = {
  title: "Crowd Signal | CAKE Index",
  description: "Set a measured allocation preference for the five-layer CAKE index.",
};

export default function VotePage() {
  return <VotingScreen />;
}
