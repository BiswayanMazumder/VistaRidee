import logo from './logo.svg';
import './App.css';
import { Route, Routes } from 'react-router-dom';
import PreloginLandingPage from './LandingPage_PreLogin/PreloginLandingPage';

function App() {
  return (
    <>
      <Routes>
        <Route path="/" element={<PreloginLandingPage />} />
      </Routes>
    </>
  );
}

export default App;
