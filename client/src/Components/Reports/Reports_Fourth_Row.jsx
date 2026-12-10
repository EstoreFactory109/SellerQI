import React,{useState} from 'react';
import { Info } from 'lucide-react';
import { useSelector } from 'react-redux';
import ToolTipBoxForTotalIssues from '../ToolTipBox/ToolTipTopLeft.jsx'
import ToolTipBoxForPotentialReimburstments from '../ToolTipBox/TootTipBoxTop.jsx'
import ToolTipBoxForAmazonReadyProducts from '../ToolTipBox/ToolTipBoxRight.jsx'

const Reports_Fourth_Row = () => {
  const info = useSelector(state => state.Dashboard.DashBoardInfo)
  const [openTooltipForTotalIssues,setOpenTooltipForTotalIssues]=useState(false)
  const [openTooltipForPotentialReimburstments,setOpenTooltipForPotentialReimburstments]=useState(false)
  const [openToolTipForAmzonReadyProducts,setOpenToolTipForAmazonReadyProducts]=useState(false)
  

  return (
    <div className='w-full h-full flex flex-wrap lg:flex-nowrap justify-between gap-4 lg:gap-2 '>
        <div className='h-full w-full lg:w-[33%] p-2 '>
          <div className='flex gap-3 items-center'>
            <p className='text-xs'>Total Issues</p>
            <div className='relative fit-content'>
            <Info className='w-3 h-3 cursor-pointer text-gray-400 hover:text-blue-400 transition-colors' onMouseEnter={() => setOpenTooltipForTotalIssues(true)} onMouseLeave={() => setOpenTooltipForTotalIssues(false)} />
            { openTooltipForTotalIssues && <ToolTipBoxForTotalIssues Information='A total number of issues in all products and the Amazon account that required attention.​ '/>}
            </div>
          </div>
          <div className='flex items-center w-full justify-between mt-3'>
            <p className='font-bold'>{info.TotalRankingerrors+info.totalErrorInConversion+info.totalErrorInAccount}</p>
           {/* <p className='text-[0.625rem] text-[#98cabb] bg-[#ECFDF3] w-12 h-4 px-1 rounded-full'>+2.50%</p>*/}
          </div>
        </div>
        <hr className='hidden md:block w-[2px] h-[9vh] bg-slate-200 my-auto mx-2'/>
        <div className='h-full w-full lg:w-1/3 p-2'>
          <div className='flex gap-3 items-center'>
            <p className='text-xs'>Potential Reimburstments</p>
            <div className='relative fit-content'>
            <img src={issue} className='w-3 h-3 cursor-pointer' onMouseEnter={() => setOpenTooltipForPotentialReimburstments(true)} onMouseLeave={() => setOpenTooltipForPotentialReimburstments(false)}/>
            { openTooltipForPotentialReimburstments && <ToolTipBoxForPotentialReimburstments Information='The estimated amount you may be eligible to recover from Amazon for lost, damaged, or overcharged items.'/>}
            </div>
          </div>
          <div className='flex items-center w-full justify-between mt-3'>
            <p className='font-bold'>${info.reimbustment.totalReimbursement}</p>
           {/* <p className='text-[0.625rem] text-[#ca8787] bg-[#fef2ef] w-12 h-4 px-1 rounded-full'>-15.05%</p>*/}
          </div>
        </div>
        <hr className='hidden md:block w-[2px] h-[9vh] bg-slate-200 my-auto mx-2'/>
        <div className='h-full w-full lg:w-1/3 p-2'>
          <div className='flex gap-3 items-center'>
            <p className='text-xs'>Amazon Ready Products</p>
            <div className='relative fit-content'>
            <img src={issue} className='w-3 h-3 cursor-pointer' onMouseEnter={() => setOpenToolTipForAmazonReadyProducts(true)} onMouseLeave={() => setOpenToolTipForAmazonReadyProducts(false)} />
            { openToolTipForAmzonReadyProducts && <ToolTipBoxForAmazonReadyProducts Information='Number of products with no issues or improvement needed.'/>}
            </div>
          </div>
          <div className='flex items-center w-full justify-between mt-3'>
            <p className='font-bold'>{info.amazonReadyProducts.length}/{info.TotalProduct.length}</p>
           { /*<p className='text-[0.625rem] text-[#98cabb] bg-[#ECFDF3] w-8 h-4 px-2 rounded-full'>+2</p>*/}
          </div>
        </div>
       
    </div>
  );
}

export default Reports_Fourth_Row;
