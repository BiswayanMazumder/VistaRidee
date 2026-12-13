import React from 'react'
import './Driverobdpage.css'
import { useNavigate } from 'react-router-dom';
import { clearSession } from '../Components/StateTransfer';
const Driver_OBD_Header = () => {
const navigate=useNavigate();
  const logout = () => {
    clearSession()
    navigate('/')
  }
    return (
        <div className='driverobdheaderstrip'>
            <div className="user_type">
                Vistaride
                <div className="user_type_grey_box">
                    Driver
                </div>
            </div>
            <div className="user_type" style={{paddingRight:"2%",fontSize:"15px"}} id='logoutdriverobd' onClick={logout}>
                Sign out
            </div>
        </div>
    )
}

export default Driver_OBD_Header
