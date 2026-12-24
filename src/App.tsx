import { useEffect } from "react";
import { AdminPage } from "./pages/AdminPage";
import { KidPage } from "./pages/KidPage";

export function App() {
  const isAdmin = window.location.pathname === "/admin" || window.location.pathname.startsWith("/admin/");

  useEffect(() => {
    document.title = isAdmin ? "Santa Radar · Admin" : "Santa Radar";
    if (isAdmin) {
      let robots = document.querySelector('meta[name="robots"]');
      if (!robots) {
        robots = document.createElement("meta");
        robots.setAttribute("name", "robots");
        document.head.appendChild(robots);
      }
      robots.setAttribute("content", "noindex, nofollow");
    }
  }, [isAdmin]);

  return isAdmin ? <AdminPage /> : <KidPage />;
}
