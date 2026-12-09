import React from 'react'
import { Package, CheckCircle } from 'lucide-react'
import { useSelector } from 'react-redux'

const AmazonReadyProducts = () => {
  const info = useSelector(state => state.Dashboard.DashBoardInfo)
  
  // Calculate total active products
  const totalProducts = info?.TotalProduct || []
  const totalActiveProducts = totalProducts.filter(product => product.status === "Active").length
  const amazonReadyCount = info?.amazonReadyProducts?.length || 0
  
  return (
    <div className='p-6 h-full'>
      <div className='flex items-center gap-2 mb-4'>
        <Package className='w-5 h-5 text-[#F2686C]' />
        <h3 className='text-lg font-semibold text-[#F8FAFC]'>Amazon Ready</h3>
      </div>
      
      <div className='space-y-4'>
        <div className='text-center'>
          <div className='text-3xl font-bold text-[#F2686C] mb-1'>
            {amazonReadyCount} / {totalActiveProducts}
          </div>
          <p className='text-sm text-[#9AA4B2]'>Ready / Active products</p>
        </div>
        
        <div className='flex items-center justify-center gap-1 px-3 py-1.5 bg-[#E5484D]/10 text-[#F2686C] rounded-full text-sm font-medium w-fit mx-auto'>
          <CheckCircle className='w-4 h-4' />
          <span>Ready to list</span>
        </div>
      </div>
    </div>
  )
}

export default AmazonReadyProducts