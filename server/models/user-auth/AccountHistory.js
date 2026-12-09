const mongoose=require('mongoose')

const AccountHistorySchema = mongoose.Schema({
    User: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        required: true,
    },
    region: {
        type: String,
        required: true,
    },
    country: {
        type: String,
        required: true,
    },
    accountHistory: [
        {
            Date:{
                type:Date,
                required:true
            },
            HealthScore:{
                type:String,
                required:true
            },
            // Distinct products (ASINs). TotalListings is the number of listings (SKU rows).
            TotalProducts:{
                type:Number,
                required:true
            },
            TotalListings:{
                type:Number
            },
            ProductsWithIssues:{
                type:Number,
                required:true
            },
            TotalNumberOfIssues:{
                type:Number,
                required:true
            },
            expireDate:{
                type:Date,
                required:true
            },
            // How TotalNumberOfIssues was counted. 2 = open tasks (from 3 Dec 2026). Older
            // entries have no value: they were counted by the earlier per-check engine, so
            // their totals are not comparable with version 2.
            countVersion:{
                type:Number
            },
            // Amazon's Account Health Rating (0-1000) behind HealthScore, which is only its bucket.
            ahrScore:{
                type:Number
            },
            // Open tasks per category when the snapshot was saved.
            byCategory:{
                type:mongoose.Schema.Types.Mixed
            },
            // Issue types with the most open tasks when the snapshot was saved.
            topTypes:[{
                _id:false,
                category:String,
                errorType:String,
                label:String,
                count:Number
            }]
        },{timestamps:true}
    ],
},
    { timestamps: true });

module.exports = mongoose.model("AccountHistory", AccountHistorySchema);