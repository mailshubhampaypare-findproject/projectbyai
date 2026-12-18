import { Link, useLocation } from "@tanstack/react-router";
import { BrandLogo } from "@/components/BrandLogo";
import { Instagram, Youtube, Linkedin, Mail } from "lucide-react";

export default function Footer() {
  const location = useLocation();
  const pathname = location.pathname;

  // Hide footer on dashboard workspace and admin pages
  const isDashboard = pathname?.startsWith("/dashboard");
  const isAdmin = pathname?.startsWith("/portal-secret-admin");

  if (isDashboard || isAdmin) {
    return null;
  }

  return (
    <footer className="border-t py-16 bg-card w-full mt-auto">
      <div className="max-w-6xl mx-auto px-6 grid md:grid-cols-2 gap-8 text-sm">
        <div className="space-y-4">
          <BrandLogo />
          <p className="text-muted-foreground text-xs leading-relaxed max-w-sm">
            Verified final-year student projects with source code, step-by-step tutorial videos, technical manuals, and an open student contributor community.
          </p>
          <div className="flex gap-2.5 pt-2">
            <a 
              href="https://instagram.com" 
              target="_blank" 
              rel="noreferrer" 
              className="h-8 w-8 rounded-full bg-accent hover:bg-primary hover:text-primary-foreground flex items-center justify-center transition-all text-muted-foreground"
            >
              <Instagram className="h-4 w-4" />
            </a>
            <a 
              href="https://youtube.com" 
              target="_blank" 
              rel="noreferrer" 
              className="h-8 w-8 rounded-full bg-accent hover:bg-primary hover:text-primary-foreground flex items-center justify-center transition-all text-muted-foreground"
            >
              <Youtube className="h-4 w-4" />
            </a>
            <a 
              href="https://linkedin.com" 
              target="_blank" 
              rel="noreferrer" 
              className="h-8 w-8 rounded-full bg-accent hover:bg-primary hover:text-primary-foreground flex items-center justify-center transition-all text-muted-foreground"
            >
              <Linkedin className="h-4 w-4" />
            </a>
          </div>
          <div className="pt-1">
            <a
              href="mailto:project.findproject@gmail.com"
              className="inline-flex items-center gap-2 text-xs text-muted-foreground hover:text-primary transition-colors font-medium"
            >
              <Mail className="h-3.5 w-3.5" />
              <span>project.findproject@gmail.com</span>
            </a>
          </div>
        </div>
        
        <div className="flex md:justify-end">
          <div className="flex flex-col gap-2.5 text-muted-foreground font-medium md:text-right">
            <Link to="/blog" className="hover:text-primary transition-colors">Blog</Link>
            <Link to="/projects" className="hover:text-primary transition-colors">Project Library</Link>
            <Link to="/contributor" className="hover:text-primary transition-colors">Contributor Hub</Link>
            <Link to="/partner" className="hover:text-primary transition-colors">Partner Program (70%)</Link>
            <Link to="/privacy" className="hover:text-primary transition-colors">Privacy Policy</Link>
            <Link to="/terms-and-condition" className="hover:text-primary transition-colors">Terms & Conditions</Link>
            <Link to="/refund" className="hover:text-primary transition-colors">Refund Policy</Link>
            <Link to="/contact" className="hover:text-primary transition-colors">Contact Us</Link>
          </div>
        </div>
      </div>
      
      <div className="max-w-6xl mx-auto px-6 border-t mt-12 pt-6 text-center text-xs text-muted-foreground">
        © {new Date().getFullYear()} Eduprojects Solution. All rights reserved.
      </div>
    </footer>
  );
}
