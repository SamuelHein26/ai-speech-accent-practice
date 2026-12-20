import ActivityTracker from "./components/ActivityTracker";
import Footer from "./components/Footer";
import Header from "./components/Header";
import { ThemeProvider } from "next-themes";
import "@fontsource/iosevka-charon/400.css";
import "@fontsource/iosevka-charon/400-italic.css";
import "@fontsource/iosevka-charon/500.css";
import "@fontsource/iosevka-charon/700.css";
import "./globals.css";

export const metadata = {
  title: "ComfTalk — AI Speech & Shadowing Practice",
  description: "Improve English fluency, rhythm, and delivery with AI-powered monologue and shadowing coaching",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning className="overflow no-scrollbar">
      <body 
        suppressHydrationWarning 
        className="flex min-h-dvh flex-col font-sans antialiased bg-ui-page text-ui-text"
      >
        <ThemeProvider attribute="class" defaultTheme="system" enableSystem={true}>
          <ActivityTracker />
          <Header />
          <div className="flex flex-1 flex-col">{children}</div>
          <Footer />
        </ThemeProvider>
      </body>
    </html>
  );
}
