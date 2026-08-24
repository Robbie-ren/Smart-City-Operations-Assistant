/** @type {import('next').NextConfig} */
const nextConfig = {
  // LangChain/LangGraph packages are ESM + use dynamic requires; keep them external
  // to the server bundle so Vercel's Node runtime loads them directly.
  serverExternalPackages: ["@langchain/core", "@langchain/openai", "@langchain/langgraph", "langsmith"],
};

export default nextConfig;
