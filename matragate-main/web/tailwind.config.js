/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        night: {
          canvas: "#0B1120",
          surface: "#111827",
          elevated: "#1E293B",
        },
      },
    },
  },
  plugins: [],
};
