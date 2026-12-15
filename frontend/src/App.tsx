import { Routes, Route } from "react-router-dom";

function Home() {
  return <h1>Invoice Automation</h1>;
}

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Home />} />
    </Routes>
  );
}
