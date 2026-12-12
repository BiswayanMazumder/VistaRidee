import React, { useEffect } from 'react'
import BookingPageHeader from './BookingPageHeader'
import './BookingPage.css';

const BookingPage = () => {
    useEffect(()=>{
        document.title='Request a ride with Vistaride'
    })
  return (
    <div>
      <BookingPageHeader/>
    </div>
  )
}

export default BookingPage
