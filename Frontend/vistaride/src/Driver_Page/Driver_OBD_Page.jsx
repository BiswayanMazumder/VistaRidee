import React, { useEffect, useState } from 'react'
import Driver_OBD_Header from './Driver_OBD_Header'
import { apiRequest, getSession } from '../Components/StateTransfer';
import './Driverobdpage.css'
const Driver_OBD_Page = () => {
  const [profile, setProfile] = useState('');
    useEffect(() => {
      if (!getSession()) return undefined
      const controller = new AbortController()
      apiRequest('/api/auth/profile', { signal: controller.signal })
        .then((data) => {
          console.log('profile response:', data.user_type)
          setProfile(data.user_type);
        })
        .catch(() => { })
      return () => controller.abort()
    }, [])
    const [StepCount,SetStepCount]=useState(0);
  return (
    <div className='egvkgfhjcdbf'>
    <Driver_OBD_Header/>
    {StepCount==0?(
      <>
        <div className='fdggfdfg'>
          <div className="accountandvehiclebox">
          
        </div>
        <div className="stepdesc">

        </div>
        </div>
      </>
    ):<></>}
    </div>
  )
}

export default Driver_OBD_Page
