import ReactMarkdown from "react-markdown"

export function StoreFooter({ contact }: { contact?: string | null }) {
  if (!contact) return null
  return (
    <footer className="relative z-10 mt-auto border-t border-border px-4 pb-14 pt-10 text-center text-sm text-muted-foreground">
      <div className="prose prose-sm mx-auto max-w-xl text-muted-foreground">
        <ReactMarkdown>{contact}</ReactMarkdown>
      </div>
    </footer>
  )
}
